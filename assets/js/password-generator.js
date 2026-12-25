(() => {
  "use strict";

  const button = document.querySelector("[data-generate-password]");
  const field = document.querySelector('input[name="password"]');
  const status = document.querySelector("[data-password-status]");

  if (!button || !field) return;

  // Use rejection sampling so every character in each alphabet has an
  // equal probability of being selected.
  function randomIndex(length) {
    const limit = Math.floor(256 / length) * length;
    const bytes = new Uint8Array(1);
    let value;
    do {
      crypto.getRandomValues(bytes);
      value = bytes[0];
    } while (value >= limit);
    return value % length;
  }

  function pick(alphabet) {
    return alphabet[randomIndex(alphabet.length)];
  }

  function shuffle(items) {
    for (let i = items.length - 1; i > 0; i -= 1) {
      const j = randomIndex(i + 1);
      [items[i], items[j]] = [items[j], items[i]];
    }
    return items;
  }

  function generatePassword(length = 20) {
    const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
    const lower = "abcdefghijkmnopqrstuvwxyz";
    const digits = "23456789";
    const symbols = "!@#$%^&*()-_=+[]{}:,.?";
    const all = upper + lower + digits + symbols;

    const chars = [
      pick(upper),
      pick(lower),
      pick(digits),
      pick(symbols)
    ];

    while (chars.length < length) chars.push(pick(all));
    return shuffle(chars).join("");
  }

  button.addEventListener("click", async () => {
    if (!window.crypto || typeof crypto.getRandomValues !== "function") {
      if (status) status.textContent = "Secure password generation is not supported in this browser.";
      return;
    }

    const password = generatePassword();
    field.value = password;
    field.type = "password";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));

    try {
      await navigator.clipboard.writeText(password);
      if (status) status.textContent = "A 20-character password was generated and copied. Store it in your password manager.";
    } catch {
      if (status) status.textContent = "A 20-character password was generated. Copy it and store it in your password manager.";
    }
  });
})();