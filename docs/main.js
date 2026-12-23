/*
  Site settings. Copy for the page lives in index.html.

  TODO(email): set FORM_ENDPOINT to the mailing-list URL, then the form can submit.
  Until this is a real https URL, the form tells the visitor the address was not saved.
  It never shows a success message for an unconfigured or placeholder endpoint.
  Send only the email field. Do not add name, company, or hidden tracking fields.

  Formspree example (replace YOUR_FORM_ID):
    https://formspree.io/f/YOUR_FORM_ID
  Buttondown example (replace YOUR_BUTTONDOWN_USERNAME):
    https://buttondown.com/api/emails/embed-subscribe/YOUR_BUTTONDOWN_USERNAME
  If the provider needs a different body than email=..., adjust submitSignup below.

  TODO(contact): replace CONTACT_EMAIL with the real team inbox.
  TODO(demo): set DEMO_URL to a verified https video.
  https://www.youtube.com/@DevOpsGoalKeeper returned HTTP 404 on 2026-12-15
  and is intentionally not linked.
*/
const FORM_ENDPOINT = "";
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

function setStatus(node, message, state) {
  if (!node) return;
  node.textContent = message;
  if (state) node.dataset.state = state;
  else delete node.dataset.state;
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

async function submitSignup(form, endpoint) {
  const status = document.querySelector("#signup-status");
  const data = new FormData(form);
  const email = data.get("email");
  if (typeof email !== "string" || email.trim() === "") {
    setStatus(status, "Enter an email address.", "error");
    return;
  }
  if (!isRealHttps(endpoint)) {
    setStatus(status, "Email updates are not turned on yet. Your address was not saved.", "blocked");
    return;
  }
  const button = form.querySelector("button[type='submit']");
  if (button) button.disabled = true;
  setStatus(status, "Sending.", "sending");
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { Accept: "application/json" },
      body: new URLSearchParams({ email: email.trim() })
    });
    if (!response.ok) {
      setStatus(status, "The signup service did not confirm delivery. Your address may not be saved.", "error");
      return;
    }
    form.reset();
    setStatus(status, "You are signed up. Only this email address was sent.", "ok");
  } catch (error) {
    setStatus(status, "The signup service did not confirm delivery. Your address may not be saved.", "error");
  } finally {
    if (button) button.disabled = false;
  }
}

function wireSignup() {
  const form = document.querySelector("#signup-form");
  if (!form) return;
  const endpoint = FORM_ENDPOINT.trim();
  const note = document.querySelector("#signup-note");
  if (isRealHttps(endpoint) && note) note.hidden = true;
  form.addEventListener("submit", function (event) {
    event.preventDefault();
    submitSignup(form, endpoint);
  });
}

wireDemo();
wireContact();
wireSignup();
