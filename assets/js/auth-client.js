(() => {
  "use strict";
  const apiBase = String(window.LINKUP_API_BASE_URL || "").replace(/\/$/, "");
  const $ = (selector) => document.querySelector(selector);
  const form = $("form[data-auth-form]");
  const status = $("[data-auth-status]");
  const submit = form?.querySelector('button[type="submit"]');
  let csrfToken = "";

  function message(text, kind = "info") {
    if (!status) return;
    status.textContent = text;
    status.dataset.kind = kind;
    status.hidden = false;
  }

  async function request(path, options = {}) {
    if (!apiBase) throw new Error("The LINKUP authentication API has not been configured yet.");
    const method = (options.method || "GET").toUpperCase();
    const headers = { "Accept": "application/json", ...(options.headers || {}) };
    if (options.body) headers["Content-Type"] = "application/json";
    if (method !== "GET") {
      if (!csrfToken) {
        const csrf = await fetch(apiBase + "/api/auth/csrf", { credentials: "include", headers: { Accept: "application/json" } });
        const data = await csrf.json().catch(() => ({}));
        if (!csrf.ok || !data.csrfToken) throw new Error(data.error || "Could not initialize secure request protection.");
        csrfToken = data.csrfToken;
      }
      headers["X-CSRF-Token"] = csrfToken;
    }
    const response = await fetch(apiBase + path, {
      ...options, method, headers, credentials: "include",
      body: options.body ? JSON.stringify(options.body) : undefined
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "The request could not be completed.");
    return data;
  }

  if (form) {
    if (!apiBase) {
      message("Account services are not live yet. This form is ready, but the API address must be configured after deployment.", "warning");
      if (submit) submit.disabled = true;
    }
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!apiBase) return;
      if (submit) submit.disabled = true;
      message("Processing…");
      try {
        const payload = Object.fromEntries(new FormData(form).entries());
        const action = form.dataset.authForm;
        let result;
        if (action === "register") {
          result = await request("/api/auth/register", { method: "POST", body: {
            email: payload.email, username: payload.username, password: payload.password, dateOfBirth: payload.dateOfBirth, ageConfirmed: payload.ageConfirmed === "true"
          }});
        } else if (action === "login") {
          result = await request("/api/auth/login", { method: "POST", body: { identifier: payload.identifier, password: payload.password }});
          window.location.replace("workspace.html");
          return;
        } else if (action === "resend-verification") {
          result = await request("/api/auth/resend-verification", { method: "POST", body: { email: payload.email }});
        } else if (action === "password-reset-request") {
          result = await request("/api/auth/password-reset/request", { method: "POST", body: { email: payload.email }});
        } else if (action === "password-reset-confirm") {
          result = await request("/api/auth/password-reset/confirm", { method: "POST", body: { token: payload.token, password: payload.password }});
        } else {
          throw new Error("Unknown form action.");
        }
        if (action === "register") {
          window.location.replace("workspace.html");
          return;
        }
        message(result.message || "Request completed.", "success");
        if (action !== "password-reset-confirm") form.reset();
      } catch (error) {
        message(error.message || "Something went wrong. Try again.", "error");
      } finally {
        if (submit) submit.disabled = false;
      }
    });
  }

  const verifyButton = $("[data-verify-email]");
  if (verifyButton) {
    const token = new URLSearchParams(location.search).get("token") || "";
    if (!token) message("No verification token was found in this link.", "error");
    verifyButton.disabled = !apiBase || !token;
    verifyButton.addEventListener("click", async () => {
      verifyButton.disabled = true;
      message("Verifying email address…");
      try {
        const result = await request("/api/auth/verify-email", { method: "POST", body: { token } });
        message(result.message || "Email verified.", "success");
      } catch (error) {
        message(error.message, "error");
        verifyButton.disabled = false;
      }
    });
  }

  document.querySelectorAll("[data-password-toggle]").forEach((toggle) => {
    const wrapper = toggle.closest(".password-input-wrap");
    const passwordField = wrapper?.querySelector('input[name="password"]');
    if (!passwordField) return;
    toggle.addEventListener("click", () => {
      const reveal = passwordField.type === "password";
      passwordField.type = reveal ? "text" : "password";
      toggle.setAttribute("aria-label", reveal ? "Hide password" : "Show password");
      toggle.setAttribute("aria-pressed", String(reveal));
    });
  });

  const tokenInput = $('input[name="token"]');
  if (tokenInput) tokenInput.value = new URLSearchParams(location.search).get("token") || "";
})();