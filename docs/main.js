/*
  Site settings. Copy for the page lives in index.html.

  SIGNUP_FORM_URL opens the Google Form for product-news signups in a new tab.
  CONTACT_FORM_URL opens the same Google Form for team contact in a new tab.
  DEMO_URL stays empty so Watch the demo keeps href="#demo" and plays the local recording.
  Set it only for an external https URL that should open in a new tab.
*/
const SIGNUP_FORM_URL = "https://docs.google.com/forms/d/e/1FAIpQLSeQYD4pQ5NKGJ4YSS6_rQkyhDgqZ9gomlNMzt7VQaMqbTZ40Q/viewform";
const CONTACT_FORM_URL = "https://docs.google.com/forms/d/e/1FAIpQLSeQYD4pQ5NKGJ4YSS6_rQkyhDgqZ9gomlNMzt7VQaMqbTZ40Q/viewform";
const DEMO_URL = "";

function isRealHttps(value) {
  if (typeof value !== "string") return false;
  const url = value.trim();
  if (!url) return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch (error) {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (/YOUR_|REPLACE_ME|xxxxxxxx|example\.com/i.test(url)) return false;
  return true;
}

function wireDemo() {
  const link = document.querySelector("#watch-demo");
  if (!link || !isRealHttps(DEMO_URL)) return;
  link.href = DEMO_URL;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  const note = document.querySelector("#demo-note");
  if (note) {
    note.textContent = "Opens the demo video in a new tab. The hero demo is the local workbench recording.";
  }
}

function wireContact() {
  const link = document.querySelector("#contact-link");
  if (!link || !isRealHttps(CONTACT_FORM_URL)) return;
  link.href = CONTACT_FORM_URL;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
}

function wireSignup() {
  const link = document.querySelector("#signup-link");
  if (!link || !isRealHttps(SIGNUP_FORM_URL)) return;
  link.href = SIGNUP_FORM_URL;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
}

wireDemo();
wireContact();
wireSignup();
