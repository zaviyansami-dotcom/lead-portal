import sendHandler from "./outreach-send.js";

export default async function handler(req, res) {
  return sendHandler(req, res);
}
