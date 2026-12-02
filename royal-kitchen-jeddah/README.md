# Royal Kitchen — Bani Malik, Jeddah

Single-file animated landing page (`index.html`). No build step.

- **3D:** three.js r128 from cdnjs. Every dish (mandi, biryani, mixed grill, shawarma, kunafa, karak) is procedural geometry, so there are no model or photo files to ship.
- **Hero:** floating mandi plate with gold rings and dust, follows the mouse and the scroll.
- **Signature showcase:** drag-to-rotate pedestal; the tabs swap dishes with a scale/spin transition.
- **Menu grid:** the card thumbnails are rendered once from the same 3D models, then the WebGL context is freed. Cards tilt in 3D on hover and filter by category.
- **Fallbacks:** reduced-motion users get static scenes. If WebGL is missing, the canvases are hidden and the rest of the page still works.

## Before going live

All business data is in the `CONFIG`, `DISHES` and `EXTRA` blocks at the top of the script. **The menu items, prices, hours, phone and WhatsApp are placeholders.** They weren't taken from the restaurant and need to be confirmed with them. The call button and WhatsApp button stay hidden until `phone` and `whatsapp` are filled in.
