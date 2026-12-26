import Mailgen from "mailgen";
import nodemailer from "nodemailer";

// Created lazily (on first use) so that process.env is already loaded by dotenv.
// Creating these at import time crashes when dotenv.config() runs after imports.
let transporter = null;
let mailGenerator = null;

const usingGmailOAuth = () =>
    Boolean(
        process.env.GOOGLE_CLIENT_ID &&
        process.env.GOOGLE_CLIENT_SECRET &&
        process.env.GOOGLE_REFRESH_TOKEN &&
        process.env.GOOGLE_USER
    );

const getTransporter = () => {
    if (transporter) return transporter;

    if (usingGmailOAuth()) {
        // Gmail via OAuth2: Nodemailer fetches fresh access tokens automatically
        transporter = nodemailer.createTransport({
            service: "gmail",
            auth: {
                type: "OAuth2",
                user: process.env.GOOGLE_USER,
                clientId: process.env.GOOGLE_CLIENT_ID,
                clientSecret: process.env.GOOGLE_CLIENT_SECRET,
                refreshToken: process.env.GOOGLE_REFRESH_TOKEN,
            },
        });
    } else {
        // Plain SMTP fallback (Mailtrap sandbox, Brevo, etc.)
        const port = Number(process.env.SMTP_PORT) || 587;
        transporter = nodemailer.createTransport({
            host: process.env.SMTP_HOST,
            port,
            secure: port === 465,
            auth: {
                user: process.env.SMTP_USER,
                pass: process.env.SMTP_PASS,
            },
        });
    }
    return transporter;
};

const getMailGenerator = () => {
    if (!mailGenerator) {
        mailGenerator = new Mailgen({
            theme: "default",
            product: {
                name: "Task Manager",
                link: process.env.FRONTEND_URL || "http://localhost:5173",
            },
        });
    }
    return mailGenerator;
};

// With Gmail the sender must be the authenticated Gmail account itself
const getFromAddress = () =>
    usingGmailOAuth()
        ? `Task Manager <${process.env.GOOGLE_USER}>`
        : process.env.MAIL_FROM;

// Throws on failure so the controller can handle it (no silent swallowing)
const sendEmail = async (options) => {
    const generator = getMailGenerator();

    await getTransporter().sendMail({
        from: getFromAddress(),
        to: options.email,
        subject: options.subject,
        text: generator.generatePlaintext(options.mailgenContent), // for clients without HTML
        html: generator.generate(options.mailgenContent),
    });
};

const emailVerificationOtpMailgenContent = (username, otp, expiresInMinutes) => {
    return {
        body: {
            name: username,
            intro: "Welcome to Task Manager! Use the code below to verify your email.",
            table: {
                data: [{ "Verification code": `${otp}` }],
            },
            outro: `This code expires in ${expiresInMinutes} minutes. If you didn't create an account, you can ignore this email.`,
        },
    };
};

const forgotPasswordMailgenContent = (username, passwordResetUrl) => {
    return {
        body: {
            name: username,
            intro: "We received a request to reset your password.",
            action: {
                instructions: "To reset your password, click the button below.",
                button: {
                    color: "#0d6533",
                    text: "Reset password",
                    link: passwordResetUrl,
                },
            },
            outro: "If you didn't request this, you can ignore this email.",
        },
    };
};

export {
    sendEmail,
    emailVerificationOtpMailgenContent,
    forgotPasswordMailgenContent,
};