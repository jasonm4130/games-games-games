// happy-dom@21 ships a partial Web Animations API whose Animation.cancel() emits unhandled
// AbortError rejections under motion-dom@15. Removing Element.prototype.animate in tests lets
// motion fall back to its deterministic JS/RAF driver without changing production behaviour.
if (typeof Element !== "undefined" && "animate" in Element.prototype) {
  Object.defineProperty(Element.prototype, "animate", {
    value: undefined,
    configurable: true,
    writable: true,
  });
}
