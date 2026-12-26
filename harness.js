process.env.PORT = "0";
process.env.DB_PATH = ":memory:";
const { server } = await import("./server.js");
if (!server.listening)
  await new Promise((resolve) => server.once("listening", resolve));
export const base =
  process.env.TEST_URL || "http://127.0.0.1:" + server.address().port;
export const close = () => server.close();
export async function post(path, data, token) {
  const r = await fetch(base + "/api/" + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
    },
    body: JSON.stringify(data),
  });
  const json = await r.json();
  if (!r.ok) throw Error(json.error);
  return json;
}
export async function guest(profile) {
  return (await post("eval/token", profile)).token;
}
