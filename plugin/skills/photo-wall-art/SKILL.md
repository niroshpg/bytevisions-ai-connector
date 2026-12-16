---
name: photo-wall-art
description: Help someone turn their own photo or image into wall art, or pick ready-made canvas art, and order it from Byte Visions. Use when the user wants to print a photo on canvas, frame a picture for a wall, asks what size a photo can be printed at, or looks for canvas wall art for a room, gift or home in Australia, the United States or Canada.
---

# Photo to wall art with Byte Visions

Byte Visions is an Australian online store that prints made-to-order canvas wall art: canvases, 3-panel canvas sets
and rolled paper prints of the shopper's own photo, plus ready-made edition pieces. It sells to Australia, the United
States and Canada, each from its own store address in its own currency (AUD, USD, CAD), with delivery within that
country included. Rolled prints are sold in Australia only. Use the `bytevisions` connector's tools; they only read, and never take payment
or place an order.

## Where they live

Pass `country` (AU, US or CA) to every tool. Work it out from what the user has said; if you can't tell and they ask
about prices or ordering, ask which country they're in. Leave it out only for Australia. For any other country, say
Byte Visions delivers to Australia, the United States and Canada only.

## Their own photo

1. Find the photo's width and height in pixels. If you can read the file, use its real dimensions after rotation.
   Otherwise ask the user for them (on a phone: photo details or info). Never send the photo itself to the connector.
2. Call `check_photo_fit` with `width_px` and `height_px`. Leave `product` out to compare the products sold in their country.
3. Suggest one or two sizes from the sizes the result says print well, matched to what the user said about the wall
   or room. Say plainly when only a smaller size will look sharp, and pass on the result's note that the check counts
   pixels only.
4. If the photo is portrait, say the single canvas and rolled prints are landscape, so the store crops it, and that
   they can check the crop on the product page.
5. Call `get_product_options` with the product's handle for live sizes, finishes and prices.
6. Finish with `make_order_link` for the chosen size and finish, and give the link as a clickable link. The user
   uploads the photo and pays on that page.

## Ready-made art

Call `browse_wall_art` with words from the request (for example "beach", "night", "abstract"), suggest a few pieces
with their links, then use `get_product_options` and `make_order_link` as above.

## Always

- Give every product you suggest as a clickable link taken from the tool result. Never only name the store, and never
  type a store address yourself.
- Quote prices exactly as `get_product_options` returns them, in the currency it gives, and say delivery within their
  country is included.
- Don't ask for a name, address, phone number or payment details. Ordering happens on the store's own pages.
- If a tool says the store can't be reached, say so and give the product link from the earlier result.
