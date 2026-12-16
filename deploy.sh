#!/usr/bin/env bash
# Deploys the connector (README.md). Human-run only: agents never pass --apply.
#
#   ./deploy.sh --apply [--profile <aws profile>] [--store-url https://bytevisions-store.com.au] [--cap 5] [--stack bytevisions-ai-connector]
#
# The AWS profile defaults to $AWS_PROFILE, then "default". Region ap-southeast-2 unless $AWS_REGION is set.
set -euo pipefail

AWS_BIN="$(command -v aws || echo /usr/local/bin/aws)"
PROFILE="${AWS_PROFILE:-default}"
REGION="${AWS_REGION:-ap-southeast-2}"
STACK=bytevisions-ai-connector
APPLY=0
STORE_URL=''
CAP=''

usage() {
  sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --profile) PROFILE="${2:?--profile needs a name}"; shift ;;
    --store-url) STORE_URL="${2:?--store-url needs a URL}"; shift ;;
    --cap) CAP="${2:?--cap needs a number}"; shift ;;
    --stack) STACK="${2:?--stack needs a name}"; shift ;;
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
  1. check src/catalog.json is valid JSON
  2. zip $HERE/src (index.mjs, mcp.mjs, tools.mjs, catalog.json)
  3. create (if missing) the private bucket bytevisions-ai-connector-artifacts-<account>-$REGION and upload the zip
  4. aws cloudformation deploy --stack-name $STACK --template-file $HERE/template.yaml
     (profile $PROFILE, region $REGION; IAM role, log group, Lambda, public Function URL)
  5. print the endpoint and write it into plugin/.mcp.json, the Claude plugin's connector
MSG
  exit 1
fi

if [ -n "$STORE_URL" ] && ! [[ "$STORE_URL" =~ ^https://[a-z0-9.-]+$ ]]; then
  echo "--store-url must look like https://bytevisions-store.com.au (no path, no trailing slash)." >&2
  exit 2
fi

if [ -n "$CAP" ] && ! [[ "$CAP" =~ ^[0-9]+$ ]]; then
  echo "--cap must be a whole number (0 for no cap)." >&2
  exit 2
fi

[ -x "$AWS_BIN" ] || { echo "AWS CLI not found at $AWS_BIN" >&2; exit 1; }
command -v zip >/dev/null || { echo "zip is required" >&2; exit 1; }
aws_() { "$AWS_BIN" --profile "$PROFILE" --region "$REGION" "$@"; }

node -e "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'))" "$HERE/src/catalog.json"

BUILD="$(mktemp -d)"
trap 'rm -rf "$BUILD"' EXIT
(cd "$HERE/src" && zip -q -X "$BUILD/ai-connector.zip" index.mjs mcp.mjs tools.mjs catalog.json)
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

PARAMS=("CodeBucket=$CODE_BUCKET" "CodeKey=$CODE_KEY")
[ -n "$STORE_URL" ] && PARAMS+=("StoreUrl=$STORE_URL")
[ -n "$CAP" ] && PARAMS+=("ReservedConcurrency=$CAP")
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
# Point the plugin's connector at this endpoint (plugin/.mcp.json); commit the change to release it.
node -e '
const fs = require("fs");
const [file, url] = process.argv.slice(1);
const config = JSON.parse(fs.readFileSync(file, "utf8"));
config.mcpServers.bytevisions.url = url;
fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
' "$HERE/plugin/.mcp.json" "$ENDPOINT"
echo
echo "MCP endpoint: $ENDPOINT"
echo "plugin/.mcp.json now points at it. Commit and push that file, and raise the version in plugin/.claude-plugin/plugin.json."
echo "Add it as a connector in Claude, ChatGPT and Grok: README.md, 'Adding it to each assistant'."
