const nodemailer = require('nodemailer');

const SMTP_HOST = process.env.SMTP_HOST;
const SMTP_PORT = process.env.SMTP_PORT;
const SMTP_USER = process.env.SMTP_USER;
const SMTP_PASS = process.env.SMTP_PASS;

let transport = null;
if (SMTP_HOST && SMTP_USER) {
  transport = nodemailer.createTransport({
    host: SMTP_HOST,
    port: parseInt(SMTP_PORT||587,10),
    secure: false,
    auth: { user: SMTP_USER, pass: SMTP_PASS }
  });
}

async function sendMail(to, subject, html) {
  if (!transport) {
    console.log('Mail fallback - no SMTP configured. To:', to, 'Subject:', subject, 'HTML:', html);
    return;
  }
  await transport.sendMail({ from: SMTP_USER, to, subject, html });
}

module.exports = { sendMail };
