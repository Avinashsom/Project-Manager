import Mailgen from "mailgen";
import nodemailer from "nodemailer";

let mailGenerator;
let transporter;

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

const getTransporter = () => {
    if (transporter) return transporter;

    const requiredVariables = ["SMTP_HOST", "SMTP_USER", "SMTP_PASS"];
    const missingVariables = requiredVariables.filter((name) => !process.env[name]);

    if (missingVariables.length) {
        throw new Error(
            `Missing required SMTP configuration: ${missingVariables.join(", ")}`
        );
    }

    const port = Number(process.env.SMTP_PORT || 587);

    transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port,
        secure: port === 465,
        auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS,
        },
    });

    return transporter;
};

const sendEmail = async (options) => {
    const generator = getMailGenerator();

    await getTransporter().sendMail({
        from: process.env.MAIL_FROM || process.env.SMTP_USER,
        to: options.email,
        subject: options.subject,
        text: generator.generatePlaintext(options.mailgenContent),
        html: generator.generate(options.mailgenContent),
    });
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
