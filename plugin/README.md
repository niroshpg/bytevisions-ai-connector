# Byte Visions

Turn a photo into canvas wall art, or find ready-made canvas art, by asking Claude. Byte Visions is an Australian
online store that prints canvases, 3-panel canvas sets and rolled prints made to order. It sells to Australia, the
United States and Canada, in each country's own currency, with delivery within the country included in the price.
Rolled prints are sold in Australia only.

## Install

In Claude, add it from Customize > Plugins once it's listed in the directory. In Claude Code:

```
/plugin marketplace add niroshpg/bytevisions-ai-connector
/plugin install bytevisions@bytevisions
```

## Use it

Ask Claude something like "Can I print this photo on a canvas for my lounge room?" or "Find me an abstract canvas
for a bedroom". Claude checks which print sizes your photo suits from its width and height in pixels, suggests a size,
shows live prices and finishes, and gives you a link to the product page. You upload the photo and pay on the
Byte Visions store; the plugin never places an order or takes payment.

The plugin has one skill, `photo-wall-art`, and one connector, `bytevisions`, with four read-only tools:
`check_photo_fit`, `browse_wall_art`, `get_product_options` and `make_order_link`.

## Data

- **What the connector receives:** a photo's width and height in pixels (never the photo), search words, and the
  product, size and finish chosen. No name, email, address, payment details or the rest of the conversation.
- **Where it goes:** the Byte Visions connector, which runs on Amazon Web Services in Sydney. To answer price
  questions, the connector reads public product data from the store's site for your country (bytevisions-store.com.au,
  store.bytevisions.com or ca.bytevisions.com).
- **What is kept:** a technical log of which tool ran, which assistant called it and whether it worked, for 30 days.
  No pixel sizes, search words or personal information are stored.
- **Links:** product links carry tags naming the assistant (for example `utm_source=claude`) so Byte Visions can
  count visits from it.

- Source code: [github.com/niroshpg/bytevisions-ai-connector](https://github.com/niroshpg/bytevisions-ai-connector)
- Privacy policy: [bytevisions-store.com.au/policies/privacy-policy](https://bytevisions-store.com.au/policies/privacy-policy)
