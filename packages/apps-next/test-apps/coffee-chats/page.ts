export const bookingPage = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Book a coffee chat</title>
<style>
body { font-family: system-ui, sans-serif; max-width: 560px; margin: 32px auto; padding: 0 16px; }
li { margin: 4px 0; } button.slot[aria-pressed="true"] { font-weight: bold; }
</style>
</head>
<body>
<h1>Book a coffee chat <span id="owner"></span></h1>
<p id="zone"></p>
<ul id="slots" aria-label="Free times"></ul>
<form id="form" hidden>
  <p>Chosen: <strong id="chosen"></strong></p>
  <label>Your name <input name="name" required /></label><br />
  <label>Your email <input name="email" type="email" required /></label><br />
  <label>What about? <input name="topic" /></label><br />
  <button type="submit">Book</button>
</form>
<p id="result" role="status"></p>
<script type="module">
const list = document.getElementById("slots");
const form = document.getElementById("form");
let chosen = null;
const answer = await fetch("api/public/slots").then((response) => response.json());
if (answer.slots === undefined) {
  document.getElementById("result").textContent = answer.error;
} else {
  document.getElementById("owner").textContent = "with " + answer.owner;
  document.getElementById("zone").textContent = answer.minutes + " minutes; times in " + answer.timeZone;
  const format = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: answer.timeZone });
  for (const slot of answer.slots.slice(0, 40)) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.className = "slot";
    button.type = "button";
    button.dataset.start = slot.start;
    button.textContent = format.format(new Date(slot.start));
    button.onclick = () => {
      chosen = slot.start;
      for (const other of list.querySelectorAll("button")) other.setAttribute("aria-pressed", String(other === button));
      document.getElementById("chosen").textContent = button.textContent;
      form.hidden = false;
    };
    item.append(button);
    list.append(item);
  }
}
form.onsubmit = async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  const response = await fetch("api/public/bookings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...data, start: chosen }),
  });
  const body = await response.json();
  document.getElementById("result").textContent = response.ok
    ? "Booked. A confirmation is on its way to " + data.email + "."
    : body.error;
  if (response.ok) form.hidden = true;
};
</script>
</body>
</html>
`;
