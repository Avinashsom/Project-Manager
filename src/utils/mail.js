import Mailgen from "mailgen";
import MailComposer from "nodemailer/lib/mail-composer/index.js";

const getMailGenerator = () =>
    new Mailgen({
        theme: "default",
        product: {
            name: "Task Manager",
            link: process.env.FRONTEND_URL || "http://localhost:5173",
        },
    });

const getAccessToken = async () => {
    const res = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        body: new URLSearchParams({
            client_id: process.env.GOOGLE_CLIENT_ID,
            client_secret: process.env.GOOGLE_CLIENT_SECRET,
            refresh_token: process.env.GOOGLE_REFRESH_TOKEN,
            grant_type: "refresh_token",
        }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`Google token error: ${JSON.stringify(data)}`);
    return data.access_token;
};

// Sends over HTTPS (Gmail API), not SMTP
const sendEmail = async (options) => {
    const generator = getMailGenerator();

    const message = await new MailComposer({
        from: `Task Manager <${process.env.GOOGLE_USER}>`,
        to: options.email,
        subject: options.subject,
        text: generator.generatePlaintext(options.mailgenContent),
        html: generator.generate(options.mailgenContent),
    })
        .compile()
        .build();

    const res = await fetch(
        "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
        {
            method: "POST",
            headers: {
                Authorization: `Bearer ${await getAccessToken()}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ raw: message.toString("base64url") }),
        }
    );
    if (!res.ok) throw new Error(`Gmail API error: ${await res.text()}`);
};

const emailVerificationOtpMailgenContent = (username, otp, expiresInMinutes) => ({
    body: {
        name: username,
        intro: "Welcome to Task Manager! Use the code below to verify your email.",
        table: { data: [{ "Verification code": `${otp}` }] },
        outro: `This code expires in ${expiresInMinutes} minutes. If you didn't create an account, you can ignore this email.`,
    },
});

const forgotPasswordMailgenContent = (username, passwordResetUrl) => ({
    body: {
        name: username,
        intro: "We received a request to reset your password.",
        action: {
            instructions: "To reset your password, click the button below.",
            button: { color: "#0d6533", text: "Reset password", link: passwordResetUrl },
        },
        outro: "If you didn't request this, you can ignore this email.",
    },
});

export { sendEmail, emailVerificationOtpMailgenContent, forgotPasswordMailgenContent };