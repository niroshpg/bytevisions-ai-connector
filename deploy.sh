#!/usr/bin/env bash
# Deploys the connector (README.md). Human-run only: agents never pass --apply.
#
#   ./deploy.sh --apply [--profile <aws profile>] [--alert-email you@example.com] [--budget 10] [--cap 5]
#                       [--store-url https://bytevisions-store.com.au] [--stack bytevisions-ai-connector]
#                       [--openai-challenge <token from the OpenAI Platform>]
# The AWS profile defaults to $AWS_PROFILE, then "default". Region ap-southeast-2 unless $AWS_REGION is set.
# --cap defaults to 5 simultaneous calls (0 for none). --alert-email adds a monthly Lambda cost alert at
# --budget US dollars (default 10); it is passed to AWS at deploy time and never written to the repo.
# --openai-challenge serves OpenAI's domain check token at /.well-known/openai-apps-challenge; kept on redeploy.
set -euo pipefail

AWS_BIN="$(command -v aws || echo /usr/local/bin/aws)"
PROFILE="${AWS_PROFILE:-default}"
REGION="${AWS_REGION:-ap-southeast-2}"
STACK=bytevisions-ai-connector
APPLY=0
STORE_URL=''
CAP=5
ALERT_EMAIL=''
BUDGET=''
OPENAI_CHALLENGE=''

usage() {
  sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --profile) PROFILE="${2:?--profile needs a name}"; shift ;;
    --store-url) STORE_URL="${2:?--store-url needs a URL}"; shift ;;
    --cap) CAP="${2:?--cap needs a number}"; shift ;;
    --stack) STACK="${2:?--stack needs a name}"; shift ;;
    --alert-email) ALERT_EMAIL="${2:?--alert-email needs an address}"; shift ;;
    --budget) BUDGET="${2:?--budget needs a whole number of US dollars}"; shift ;;
    --openai-challenge) OPENAI_CHALLENGE="${2:?--openai-challenge needs the token}"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

HERE="$(cd "$(dirname "$0")" && pwd)"

if [ "$APPLY" != 1 ]; then
  cat <<MSG
Refusing to deploy without --apply. Nothing was sent to AWS.

With --apply this script would:
  1. check src/catalog.json and src/markets.json are valid JSON
  2. zip $HERE/src (index.mjs, mcp.mjs, tools.mjs, catalog.json, markets.json)
  3. create (if missing) the private bucket bytevisions-ai-connector-artifacts-<account>-$REGION and upload the zip
  4. check the account can take a cap of $CAP simultaneous calls (skips the cap with a warning if not)
  5. aws cloudformation deploy --stack-name $STACK --template-file $HERE/template.yaml
     (profile $PROFILE, region $REGION; IAM role, log group, Lambda, public Function URL,
      and a monthly Lambda cost alert if --alert-email is given)
  6. print the endpoint and write it into plugin/.mcp.json (Claude plugin) and openai/mcp.json (ChatGPT plugin)
MSG
  exit 1
fi

if [ -n "$STORE_URL" ] && ! [[ "$STORE_URL" =~ ^https://[a-z0-9.-]+$ ]]; then
  echo "--store-url must look like https://bytevisions-store.com.au (no path, no trailing slash)." >&2
  exit 2
fi

if ! [[ "$CAP" =~ ^[0-9]+$ ]]; then
  echo "--cap must be a whole number (0 for no cap)." >&2
  exit 2
fi

if [ -n "$ALERT_EMAIL" ] && ! [[ "$ALERT_EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]]; then
  echo "--alert-email must be an email address." >&2
  exit 2
fi

if [ -n "$BUDGET" ] && ! [[ "$BUDGET" =~ ^[1-9][0-9]*$ ]]; then
  echo "--budget must be a whole number of US dollars, 1 or more." >&2
  exit 2
fi

if [ -n "$OPENAI_CHALLENGE" ] && ! LC_ALL=C bash -c '[[ "$1" =~ ^[!-~]{1,512}$ ]]' _ "$OPENAI_CHALLENGE"; then
  echo "--openai-challenge must be the token exactly as the OpenAI Platform shows it (no spaces)." >&2
  exit 2
fi

[ -x "$AWS_BIN" ] || { echo "AWS CLI not found at $AWS_BIN" >&2; exit 1; }
command -v zip >/dev/null || { echo "zip is required" >&2; exit 1; }
aws_() { "$AWS_BIN" --profile "$PROFILE" --region "$REGION" "$@"; }

node -e "for (const f of process.argv.slice(1)) JSON.parse(require('fs').readFileSync(f,'utf8'))" "$HERE/src/catalog.json" "$HERE/src/markets.json"

BUILD="$(mktemp -d)"
trap 'rm -rf "$BUILD"' EXIT
(cd "$HERE/src" && zip -q -X "$BUILD/ai-connector.zip" index.mjs mcp.mjs tools.mjs catalog.json markets.json)
HASH="$(shasum -a 256 "$BUILD/ai-connector.zip" | cut -c1-16)"
CODE_KEY="ai-connector/$HASH.zip"

ACCOUNT="$(aws_ sts get-caller-identity --query Account --output text)"
CODE_BUCKET="bytevisions-ai-connector-artifacts-$ACCOUNT-$REGION"
if ! aws_ s3api head-bucket --bucket "$CODE_BUCKET" >/dev/null 2>&1; then
  echo "Creating artifacts bucket $CODE_BUCKET"
  aws_ s3api create-bucket --bucket "$CODE_BUCKET" --create-bucket-configuration "LocationConstraint=$REGION" >/dev/null
  aws_ s3api put-public-access-block --bucket "$CODE_BUCKET" \
    --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
fi
echo "Uploading s3://$CODE_BUCKET/$CODE_KEY"
aws_ s3 cp "$BUILD/ai-connector.zip" "s3://$CODE_BUCKET/$CODE_KEY" --only-show-errors

# AWS keeps at least 100 of the account's concurrency unreserved, so new accounts (total limit 10) can't
# take a cap. Check first rather than fail the stack. The stack's own cap counts as unreserved again here.
if [ "$CAP" != 0 ]; then
  UNRESERVED="$(aws_ lambda get-account-settings --query 'AccountLimit.UnreservedConcurrentExecutions' --output text)"
  CURRENT="$(aws_ lambda get-function-concurrency --function-name "$STACK" --query 'ReservedConcurrentExecutions' --output text 2>/dev/null || true)"
  [[ "$CURRENT" =~ ^[0-9]+$ ]] && UNRESERVED=$((UNRESERVED + CURRENT))
  if [ $((UNRESERVED - CAP)) -lt 100 ]; then
    echo "WARNING: this account's Lambda limit is too low for a cap ($UNRESERVED unreserved; AWS keeps 100 free)."
    echo "         Deploying with no cap. Ask AWS Support to raise the Lambda concurrency limit, then deploy again."
    CAP=0
  fi
fi

PARAMS=("CodeBucket=$CODE_BUCKET" "CodeKey=$CODE_KEY" "ReservedConcurrency=$CAP")
# Left out, CloudFormation keeps the alert email from the last deploy, so a redeploy doesn't drop the alert.
[ -n "$ALERT_EMAIL" ] && PARAMS+=("AlertEmail=$ALERT_EMAIL")
[ -n "$STORE_URL" ] && PARAMS+=("StoreUrl=$STORE_URL")
[ -n "$BUDGET" ] && PARAMS+=("MonthlyBudgetUsd=$BUDGET")
# Left out, CloudFormation keeps the token from the last deploy.
[ -n "$OPENAI_CHALLENGE" ] && PARAMS+=("OpenAiChallengeToken=$OPENAI_CHALLENGE")
echo "Deploying stack $STACK ($PROFILE, $REGION)"
aws_ cloudformation deploy \
  --stack-name "$STACK" \
  --template-file "$HERE/template.yaml" \
  --capabilities CAPABILITY_IAM \
  --no-fail-on-empty-changeset \
  --tags project=bytevisions-ai-connector \
  --parameter-overrides "${PARAMS[@]}"

URL="$(aws_ cloudformation describe-stacks --stack-name "$STACK" --query "Stacks[0].Outputs[?OutputKey=='FunctionUrl'].OutputValue" --output text)"
ENDPOINT="${URL%/}/mcp"
# Point both plugins' connector at this endpoint; commit the changes to release them.
node -e '
const fs = require("fs");
const [url, ...files] = process.argv.slice(1);
for (const file of files) {
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  config.mcpServers.bytevisions.url = url;
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
}
' "$ENDPOINT" "$HERE/plugin/.mcp.json" "$HERE/openai/mcp.json"
echo
echo "MCP endpoint: $ENDPOINT"
echo "plugin/.mcp.json and openai/mcp.json now point at it. Commit and push both, and raise the plugins' versions."
echo "Domain check for ChatGPT: ${URL%/}/.well-known/openai-apps-challenge (needs --openai-challenge once)."
echo "Add it as a connector in Claude, ChatGPT and Grok: README.md, 'Adding it to each assistant'."
echo "Cap: $CAP simultaneous calls (0 means none)."
if [ -n "$ALERT_EMAIL" ]; then
  echo "Cost alert: AWS Budgets emails $ALERT_EMAIL; it's an alert, it doesn't switch anything off."
else
  echo "No --alert-email given: an alert from an earlier deploy stays as it was; none is added on a first deploy."
fi
