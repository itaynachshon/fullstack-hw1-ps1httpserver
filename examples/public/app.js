const output = document.getElementById("output");

function show(label, status, data) {
  output.textContent =
    label + "  ->  " + status + "\n\n" + JSON.stringify(data, null, 2);
}

async function call(method, url, body) {
  const options = { method };
  if (body !== undefined) {
    options.headers = { "content-type": "application/json" };
    options.body = JSON.stringify(body);
  }
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  show(method + " " + url, res.status, data);
}

document.querySelectorAll("button[data-get]").forEach((btn) => {
  btn.addEventListener("click", () => call("GET", btn.dataset.get));
});

document.getElementById("create").addEventListener("click", () => {
  call("POST", "/api/users", {
    name: "Grace Hopper",
    email: "grace@example.com",
  });
});
