(() => {
  "use strict";

  document.addEventListener("click", (event) => {
    const toggle = event.target.closest("[data-password-toggle]");
    if (!toggle) return;

    event.preventDefault();
    event.stopPropagation();

    const wrapper = toggle.closest(".password-input-wrap");
    const passwordField = wrapper?.querySelector('input[name="password"]');
    if (!passwordField) return;

    const showPassword = passwordField.type === "password";
    passwordField.type = showPassword ? "text" : "password";
    toggle.setAttribute("aria-label", showPassword ? "Hide password" : "Show password");
    toggle.setAttribute("aria-pressed", String(showPassword));
  });
})();
