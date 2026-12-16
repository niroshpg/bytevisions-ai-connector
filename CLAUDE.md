# Agent rules

- Agents may edit the code, run `npm test`, `npm start` and `./deploy.sh` without `--apply` (it only prints what it would do).
- Never run `./deploy.sh --apply`. Deploying, adding the connector in an assistant, submitting it to a directory,
  verifying an identity and accepting a platform's terms are the owner's steps.
- Keep every tool read-only: no cart, checkout, order, customer photo or personal data goes through the connector.
- This repository is public. Never commit credentials, AWS account ids, Shopify tokens or anything from the
  private store repository other than `src/catalog.json` and `test/fit-fixtures.json`.
- `plugin/` is what people install from the Claude directory. Keep it to the manifest, `.mcp.json`, skills,
  README and LICENSE; run `claude plugin validate ./plugin` and `npm test` after changing it, and raise `version`
  in `plugin/.claude-plugin/plugin.json` for every release. Never add credentials, headers or a `bin/` folder.
- `openai/` is the ChatGPT plugin (Agent Plugins format). Keep its name and version in step with `plugin/`, keep
  prices, delivery offers and promotions out of its listing text, and keep its 5 positive and 3 negative review
  cases matching the real tools. Never commit the OpenAI domain check token; it is passed at deploy time.
