export default async function handler(req, res) {
  return res.status(200).json({ ok: true, repliesFound: 0, bouncesFound: 0 });
}
