(() => {
  "use strict";
  function initials(name, username) {
    const source = String(name || "").trim() || String(username || "").trim();
    if (!source) return "L";
    const parts = source.split(/[\s._-]+/).filter(Boolean);
    if (parts.length > 1) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    return (parts[0] || "L").slice(0, 2).toUpperCase();
  }
  function identiconDataUri(name, seed = "") {
    const source = String(seed || name || "linkup");
    let hash = 2166136261;
    for (let i = 0; i < source.length; i++) hash = Math.imul(hash ^ source.charCodeAt(i), 16777619);
    const hue = Math.abs(hash) % 360;
    const cells = [];
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 3; x++) {
        hash = Math.imul(hash ^ (x * 17 + y * 31 + source.charCodeAt((x + y) % source.length)), 16777619);
        if ((hash >>> 0) % 2) {
          cells.push('<rect x="' + (x * 20 + 2) + '" y="' + (y * 20 + 2) + '" width="16" height="16" rx="4"/>');
          if (x !== 2) cells.push('<rect x="' + ((4 - x) * 20 + 2) + '" y="' + (y * 20 + 2) + '" width="16" height="16" rx="4"/>');
        }
      }
    }
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 104 104"><rect width="104" height="104" rx="52" fill="hsl(' + hue + ' 34% 18%)"/><g fill="hsl(' + hue + ' 72% 68%)">' + cells.join("") + '</g></svg>';
    return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
  }
  function setImage(img, name, photoUrl, seed = "") {
    if (!img) return;
    const fallback = identiconDataUri(name, seed);
    img.onerror = () => { img.onerror = null; img.src = fallback; };
    img.src = photoUrl || fallback;
    img.alt = name ? name + " profile photo" : "LINKUP member avatar";
  }
  window.LINKUP_AVATAR = Object.freeze({ initials, identiconDataUri, setImage });
})();
