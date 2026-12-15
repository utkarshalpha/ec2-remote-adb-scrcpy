// Kept out of login.html so the page works under a script-src 'self' policy.
if (new URLSearchParams(location.search).has("failed")) {
  document.getElementById("failed").hidden = false;
}
