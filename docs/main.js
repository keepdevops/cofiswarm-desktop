/*
  Site settings. Copy for the page lives in index.html.

  SIGNUP_FORM_URL opens the Google Form for product-news signups in a new tab.
  TODO(contact): replace CONTACT_EMAIL with the real team inbox.
  TODO(demo): set DEMO_URL to a verified https video.
  https://www.youtube.com/@DevOpsGoalKeeper returned HTTP 404 on 2026-12-15
  and is intentionally not linked.
*/
const SIGNUP_FORM_URL = "https://docs.google.com/forms/d/e/1FAIpQLSeQYD4pQ5NKGJ4YSS6_rQkyhDgqZ9gomlNMzt7VQaMqbTZ40Q/viewform";
const CONTACT_EMAIL = "REPLACE_ME@example.com";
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
    note.textContent = "Opens the demo video in a new tab. You can still swap the animated graph below for a GIF or video file.";
  }
}

function wireContact() {
  const link = document.querySelector("#contact-email");
  if (!link || !CONTACT_EMAIL) return;
  link.href = "mailto:" + CONTACT_EMAIL;
  const label = document.querySelector("#contact-email-label");
  if (label) label.textContent = CONTACT_EMAIL;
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
