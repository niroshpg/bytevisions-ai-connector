# Byte Visions AI connector

The store's catalogue data in `src/catalog.json` is generated from the Byte Visions store configuration
(private repo) with its `npm run connector:catalog` script. Everything else here is self-contained.

A small MCP server that lets shoppers reach the store from AI assistants. One endpoint works in all three:

- **Claude** as a custom connector, and later from Anthropic's connector directory
- **ChatGPT** as an app built on the Apps SDK, which speaks MCP (OpenAI now calls these plugins)
- **Grok** as a custom connector

It's a Lambda (Node.js 22, ESM, no npm dependencies) behind a public Function URL, deployed the same way
as the store's other small services. It is read-only: it reads `src/catalog.json` and the storefront's public Ajax
endpoints, and the most it returns is a link to a product page. It never creates a cart, an order or a
checkout, and no tool accepts a photo, a name or an address.

## What the assistant can do

| Tool | What it does | Reads |
|---|---|---|
| `check_photo_fit` | From a photo's width and height in pixels, gives each size of Your Photo on Canvas, the 3-panel set and the rolled print a tier (sharp, enhanced, soft, too small) | `catalog.json` |
| `browse_wall_art` | Lists the ready-made pieces of every edition, filtered by words such as "beach" or "abstract" | `catalog.json` |
| `get_product_options` | Live sizes, finishes, prices (in the shopper's currency, delivery in their country included) and availability of one product | `GET /products/<handle>.js` on the shopper's storefront |
| `make_order_link` | Product page link with the chosen variant selected and UTM tags | `GET /products/<handle>.js` |

A typical chat: the shopper shares a photo and says it's for the living room. The assistant reads the
photo's pixel size, calls `check_photo_fit`, suggests two sizes that print well, calls
`get_product_options` for prices and finishes, then `make_order_link`. The shopper opens the link,
uploads the photo on the product page, where the same check runs again, and pays on the store.

`check_photo_fit` uses the same formula as the store's product page, with the thresholds and print pixels copied
into `src/catalog.json`. `test/fit-fixtures.json` holds the product page's own results for a set of photos, and a
test fails if the connector disagrees.

Every tool takes an optional `country` (AU, US or CA; Australia when left out). It picks the store's Shopify market
from `src/markets.json`: the storefront address the prices are read from and the links point to
(bytevisions-store.com.au, store.bytevisions.com, ca.bytevisions.com), so prices come back in AUD, USD or CAD.
The US and Canada catalogues are canvas only, so the rolled print is offered in Australia alone. Keep
`markets.json` in step when a market's domain or catalogue changes in Shopify.

Tools only accept handles of Byte Visions products, so the connector can't be used to fetch anything else.

### Counting orders from each assistant

On `initialize` the server reads the assistant's `clientInfo.name` and issues an `Mcp-Session-Id` such as
`bv1-claude-<random>`. Clients send it back on every call, so links carry `utm_source=claude`, `chatgpt`
or `grok`, with `utm_medium=ai-connector` and `utm_campaign=bytevisions-connector`. Shopify's
**Analytics > Reports > Sessions by referrer** and order attribution then show which assistant sent the visit.
The session id holds no personal data and the server stores nothing.

## Files

| File | Purpose |
|---|---|
| `src/index.mjs` | Lambda entry (`index.handler`): loads `catalog.json`, applies `STORE_URL`, logs one JSON line per event |
| `src/mcp.mjs` | Streamable HTTP transport (stateless JSON, no SSE), JSON-RPC, protocol negotiation, session ids |
| `src/tools.mjs` | Tool definitions with explicit read-only annotations, and their implementations |
| `src/markets.json` | The store's three Shopify markets: each country's storefront address, currency and which photo products it sells |
| `src/catalog.json` | Sizes, print pixels, quality thresholds and edition pieces, generated from the store's configuration |
| `local-server.mjs` | `npm start`: the same handler as a local HTTP server for testing |
| `template.yaml` | CloudFormation: role, log group, Lambda, public Function URL, optional cost alert and OpenAI domain token |
| `deploy.sh` | Zip, upload and deploy. Refuses to run without `--apply` |
| `PRIVACY.md` | Draft wording for the store's privacy policy, needed for ChatGPT's review and Anthropic's directory |
| `openai/` | The ChatGPT plugin: `plugin.json` (listing, review test cases, countries), `mcp.json` and the icon |
| `package-openai.sh` | `npm run package:openai`: zips `openai/` for upload in the OpenAI Platform dashboard |
| `plugin/` | The Claude plugin: manifest, the connector's address (`.mcp.json`), the `photo-wall-art` skill, README and licence |
| `.claude-plugin/marketplace.json` | Lets Claude Code install the plugin straight from this repo |
| `LICENSE` | MIT |
| `test/` | `npm test`: protocol, tools, the photo check against `fit-fixtures.json`, and the plugin's directory rules. No network or AWS needed |

## Run it on your computer

Needs Node 22. Nothing to install for the server itself.

```bash
git clone https://github.com/niroshpg/bytevisions-ai-connector.git && cd bytevisions-ai-connector
npm test
npm start                      # http://localhost:8787/mcp, Ctrl+C to stop
```

It runs the same handler as the Lambda, on 127.0.0.1 only. Prices come live from the store; the other
tools work offline. Try it in another terminal:

```bash
curl -s -X POST http://localhost:8787/mcp -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"check_photo_fit","arguments":{"width_px":4032,"height_px":3024}}}'
```

**MCP Inspector** (a web page for calling each tool by hand):

```bash
npx @modelcontextprotocol/inspector
```

In the page that opens, set Transport to Streamable HTTP, URL to `http://localhost:8787/mcp`, and Connect.

**Claude Code:**

```bash
claude mcp add --transport http bytevisions http://localhost:8787/mcp
```

Then ask Claude something like "My photo is 4032 by 3024. What canvas size can I print?". Remove it with
`claude mcp remove bytevisions`.

**Claude Desktop:** custom connectors in Settings need a public https address, so for a local test add this to
`claude_desktop_config.json` (Settings > Developer > Edit Config) and restart Claude Desktop:

```json
{
  "mcpServers": {
    "bytevisions": { "command": "npx", "args": ["-y", "mcp-remote", "http://localhost:8787/mcp"] }
  }
}
```

**ChatGPT and Grok** only accept a public https address. Either deploy (below) or open a temporary tunnel
while the local server runs, and use the printed address with `/mcp` on the end:

```bash
cloudflared tunnel --url http://localhost:8787   # prints https://<random>.trycloudflare.com
```

Anyone with that address can call the connector while the tunnel is open, so close it when you're done.

## Deploy (owner only)

```bash
npm test
./deploy.sh --apply --profile <your AWS profile> --alert-email <your email>   # region ap-southeast-2
```

It prints the endpoint, an `https://<id>.lambda-url.ap-southeast-2.on.aws/` address.

Cost guards, because the endpoint is public with no sign-in:

- **Cap:** at most 5 calls run at once by default (`--cap 10` to change, `--cap 0` for none). AWS keeps 100 of
  the account's Lambda concurrency free, so new accounts (total limit 10) can't take a cap. The script checks
  first and deploys without one, with a warning, rather than failing.
- **Alert:** `--alert-email` adds an AWS Budgets alert on the account's monthly Lambda spend, US$10 by default
  (`--budget 20` to change). It emails at 80% of actual spend and when the month's forecast passes 100%. AWS
  sends a confirmation email first. It only alerts; the cap is what limits. The address goes to AWS at deploy
  time and is never written to this public repo. Later deploys keep it unless you pass a new one.

A custom domain such as
`ai.bytevisions.com` (CloudFront in front of the Function URL) reads better in directory listings but isn't
needed to start.

Check it answers before adding it anywhere:

```bash
curl -s -X POST "$URL" -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Claude plugin (plugin/)

The plugin pairs the connector with a skill, `photo-wall-art`, that tells Claude how to go from "can I print this
photo?" to a size, a price and a product link. People add it from Customize > Plugins on claude.ai and use it in
chat, Cowork and Claude Code.

`plugin/.mcp.json` holds the connector's address. It is empty until the first deploy; `./deploy.sh --apply` writes
the endpoint in, and you commit that change. Raise `version` in `plugin/.claude-plugin/plugin.json` with every
release.

### Test it

```bash
claude plugin validate ./plugin                 # format and structure
npm start                                       # local connector, in another terminal
claude mcp add --transport http bytevisions-local http://localhost:8787/mcp
claude --plugin-dir ./plugin                    # Claude Code with the skill loaded
```

Ask "My photo is 4032 by 3024, what canvas can I print?". After deploying, zip the `plugin` folder and upload it in
claude.ai under Customize > Plugins > Add > Upload plugin to try it in chat and Cowork; connect the connector from
the plugin's Connectors tab.

### Submit it to the Claude directory

Follow https://claude.com/docs/plugins/pre-submission-checklist. Before submitting:

1. Check the listing icon at `plugin/.claude-plugin/icon.png` (the Byte Visions mark, 1024 px square). The directory
   takes the icon only on the first submission and never changes it afterwards.
2. Deploy, commit the updated `plugin/.mcp.json`, and publish the privacy wording in `PRIVACY.md` on the store.
3. In claude.ai/directory/manage choose Submit new > Plugin bundle. Repository `niroshpg/bytevisions-ai-connector`,
   plugin path `plugin`, branch `main`. Select Validate and fix anything marked Blocking.
4. Answer the data handling questions from `plugin/README.md`'s Data section: no personal data read or stored, no
   data sent anywhere but the declared connector, logs kept 30 days, not aimed at under-18s.
5. Submit the connector itself too, as an MCP connector listing with the same address, as the directory asks for a
   plugin that uses a server you run.

## ChatGPT plugin (openai/)

`openai/plugin.json` is the listing and review package in OpenAI's Agent Plugins format: name, descriptions,
category, links, example prompts, brand colour, the five positive and three negative review test cases, the
commerce declaration and the countries. `openai/mcp.json` holds the connector's address, written by
`./deploy.sh --apply` like the Claude plugin's. The listing text leaves out prices and delivery offers, which
OpenAI's rules don't allow there; the connector itself still gives live prices in chat.

### Submit it to ChatGPT

1. In the OpenAI Platform dashboard, verify your developer identity and start a new app submission.
2. Deploy, commit the updated `openai/mcp.json`, then build the package:

   ```bash
   npm run package:openai        # writes dist/bytevisions-wall-art-openai.zip
   ```

3. Upload the ZIP. When the dashboard shows the domain verification token, deploy once more with it, so the
   connector serves it at `<endpoint host>/.well-known/openai-apps-challenge`:

   ```bash
   ./deploy.sh --apply --profile bytvisions --openai-challenge <token>
   ```

   Later deploys keep the token without the flag. Then select Verify in the dashboard.
4. Check the review answers: record a short walkthrough video and add its link (in `review.demo_recording_url` or
   the dashboard), check the support, privacy and terms pages load, and confirm the countries.
5. Answer the policy attestations and submit. These are yours to answer; nothing in this repo answers them.

Try it before submitting: Developer mode in ChatGPT settings, then create an app with the endpoint.

## Adding it to each assistant

What anyone can do today, with no review, versus what needs a listing:

| Assistant | Use it yourself or share the address | Listing for everyone |
|---|---|---|
| Claude | Customize > Connectors > Add > Add custom connector, paste the endpoint, no sign-in. Paid plans | Submit through Claude's directory management page. Free, reviewed, shows an unverified notice until then |
| ChatGPT | Developer mode in ChatGPT settings, then create an app with the endpoint | Submit in the OpenAI Platform dashboard after verifying your identity. Needs a published privacy policy and a support contact. Free |
| Grok | grok.com/connectors > New Connector > Custom, paste the endpoint. Paid tiers | No third-party catalog yet; shoppers add it by address |

A short page on the store ("Use Byte Visions in Claude, ChatGPT or Grok") with the endpoint and these steps
is how shoppers find it until the listings are approved.

### ChatGPT review points this build already meets

- Physical goods only, bought on the store's own domain (external checkout). The links go to product pages,
  never straight to a checkout.
- Every tool sets `readOnlyHint: true`, `destructiveHint: false` and `openWorldHint: false`.
- No sign-in, so no demo account is needed.

Still needed from the owner: identity verification, the privacy policy wording (`PRIVACY.md`), a monitored
support email, and the listing text and icon.

## Updating the catalogue

When sizes, editions or quality thresholds change in the store, regenerate the data there and copy it here:

```bash
# in the bytevision-store checkout, with this repo cloned next to it
npm run connector:catalog -- --out ../bytevisions-ai-connector/src/catalog.json --fixtures ../bytevisions-ai-connector/test/fit-fixtures.json
```

Then run `npm test` here, commit, and deploy again.

## Shopify already covers part of this

Shopify's agentic storefronts share the catalogue with ChatGPT and Microsoft Copilot, with checkout in the
chat for US shoppers, and with Google's AI Mode and Gemini for US, Canadian and Australian shoppers. That is
on by default under **Sales channels > Agentic** in Shopify admin. This connector adds what those don't:
the photo size check, the store's own wording, and links that count orders per assistant.
