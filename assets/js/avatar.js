(() => {
  "use strict";
  function initials(name, username) {
    const source = String(name || "").trim() || String(username || "").trim();
    if (!source) return "L";
    const parts = source.split(/[\\s._-]+/).filter(Boolean);
    if (parts.length > 1) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    return (parts[0] || "L").slice(0, 2).toUpperCase();
  }
  window.LINKUP_AVATAR = Object.freeze({ initials });
})();
