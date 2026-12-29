"use strict";

const CACHE_NAME = "linkup-shell-v34";
const APP_SHELL = [
  "index.html",
  "about.html",
  "how-it-works.html",
  "projects.html",
  "discovery.html",
  "communities.html",
  "login.html",
  "signup.html",
  "workspace.html",
  "messages.html",
  "assets/css/site.css",
  "assets/css/workspace.css",
  "assets/css/workspace.css?v=space-efficiency-1",
  "assets/css/messages.css",
  "assets/css/messages.css?v=20261226-11",
  "assets/css/app-shell.css",
  "assets/css/app-shell.css?v=chat-fullwidth-profile-1",
  "assets/js/site.js",
  "assets/js/avatar.js",
  "assets/js/avatar.js?v=20261226-1",
  "assets/js/data.js",
  "assets/js/auth-config.js",
  "assets/js/auth-client.js",
  "assets/js/workspace-client.js",
  "assets/js/workspace-client.js?v=space-efficiency-1",
  "assets/js/messages.js",
  "assets/js/messages.js?v=chat-media-voice-1",
  "assets/images/favicon.svg"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL.map(path => new URL(path, self.registration.scope).toString())))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key.startsWith("linkup-shell-") && key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      }).catch(async () => {
        const cached = await caches.match(request);
        return cached || caches.match(new URL("index.html", self.registration.scope));
      })
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => cached || fetch(request).then(response => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
      }
      return response;
    }))
  );
});
