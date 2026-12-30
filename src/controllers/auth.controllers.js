import { User } from "../models/user.models.js";
import { ApiResponse } from "../utils/api-response.js";
import { asyncHandler } from "../utils/async-handler.js";
import { ApiError } from "../utils/api-error.js";
import {
    emailVerificationOtpMailgenContent,
    forgotPasswordMailgenContent,
    sendEmail,
} from "../utils/mail.js";
import crypto from "crypto";
import jwt from "jsonwebtoken";

// ---------- Config ----------
const OTP_EXPIRY_MINUTES = 10; // must match the expiry set in user.generateOtp()
const OTP_MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds

const isProduction = process.env.NODE_ENV === "production";

// secure:true only works over HTTPS, so it is enabled in production only.
// sameSite "none" is needed when frontend and backend are on different domains.
const cookieOptions = {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? "none" : "lax",
};

// Fields that must never be sent to the client
const SAFE_USER_SELECT =
    "-password -refreshToken -emailVerificationToken -emailVerificationExpiry -emailVerificationAttempts -emailVerificationLastSentAt -forgetPasswordToken -forgetPasswordExpiry";

const hashValue = (value) =>
    crypto.createHash("sha256").update(String(value)).digest("hex");

// ---------- Helpers ----------
const generateAccessAndRefreshToken = async (userId) => {
    try {
        const user = await User.findById(userId);
        const accessToken = user.generateAccessToken();
        // FIX: generateRefreshToken is async, so it must be awaited.
        // Without await, a Promise was being stored instead of the token.
        const refreshToken = await user.generateRefreshToken();

        user.refreshToken = refreshToken;
        await user.save({ validateBeforeSave: false });
        return { accessToken, refreshToken };
    } catch (error) {
        throw new ApiError(500, "Access and refresh token generation error");
    }
};

// Generates a fresh OTP, stores its hash on the user and emails the plain OTP.
// The caller is responsible for saving the user BEFORE calling sendOtpEmail.
const setOtpOnUser = (user) => {
    const { otp, hashedOtp, otpExpiry } = user.generateOtp();
    user.emailVerificationToken = hashedOtp;
    user.emailVerificationExpiry = otpExpiry;
    user.emailVerificationAttempts = 0;
    user.emailVerificationLastSentAt = Date.now();
    return otp;
};

const sendOtpEmail = async (user, otp) => {
    await sendEmail({
        email: user.email,
        subject: "Your Task Manager verification code",
        mailgenContent: emailVerificationOtpMailgenContent(
            user.username,
            otp,
            OTP_EXPIRY_MINUTES
        ),
    });
};

// ---------- Controllers ----------
const registerUser = asyncHandler(async (req, res) => {
    const { email, username, password } = req.body;

    const existedUser = await User.findOne({
        $or: [{ username }, { email }],
    });

    if (existedUser) {
        if (existedUser.email === email && !existedUser.isEmailVerified) {
            throw new ApiError(
                409,
                "This email is registered but not verified. Please verify your email using the code we sent, or request a new code.",
                [{ code: "EMAIL_NOT_VERIFIED", email }]
            );
        }
        throw new ApiError(409, "User with this email or username already exists", []);
    }

    const user = new User({
        email,
        password,
        username,
        isEmailVerified: false,
    });

    const otp = setOtpOnUser(user);
    if (process.env.NODE_ENV !== "production") console.log(`[DEV] OTP for ${user.email}: ${otp}`);
    await user.save();

    // If the email cannot be sent, remove the account so the user is not
    // left with an unusable, unverifiable account.
    try {
        await sendOtpEmail(user, otp);
    } catch (error) {
        console.error("Verification email failed:", error);
        await User.findByIdAndDelete(user._id);
        throw new ApiError(
            500,
            "Could not send the verification email. Please try again later."
        );
    }

    const createduser = await User.findById(user._id).select(SAFE_USER_SELECT);
    if (!createduser) {
        throw new ApiError(500, "Something went wrong while registering the user");
    }

    return res
        .status(201)
        .json(
            new ApiResponse(
                201,
                { createduser },
                "User registered successfully. A verification code has been sent to your email."
            )
        );
});

const login = asyncHandler(async (req, res) => {
    const { email, password } = req.body;

    if (!email) {
        throw new ApiError(400, "Email is required");
    }

    const user = await User.findOne({ email });
    if (!user) {
        throw new ApiError(401, "Invalid credentials");
    }

    const isPasswordValid = await user.isPasswordCorrect(password);
    if (!isPasswordValid) {
        throw new ApiError(401, "Invalid credentials");
    }

    // Checked AFTER the password so that only the real owner learns the status.
    if (!user.isEmailVerified) {
        throw new ApiError(
            403,
            "Please verify your email before logging in",
            [{ code: "EMAIL_NOT_VERIFIED", email: user.email }]
        );
    }

    const { accessToken, refreshToken } = await generateAccessAndRefreshToken(user._id);

    const loggedInUser = await User.findById(user._id).select(SAFE_USER_SELECT);

    return res
        .status(200)
        .cookie("accessToken", accessToken, cookieOptions)
        .cookie("refreshToken", refreshToken, cookieOptions)
        .json(
            new ApiResponse(
                200,
                {
                    user: loggedInUser,
                    accessToken,
                    refreshToken,
                },
                "User logged in successfully"
            )
        );
});

const logoutUser = asyncHandler(async (req, res) => {
    await User.findByIdAndUpdate(
        req.user._id,
        { $set: { refreshToken: "" } },
        { new: true }
    );

    return res
        .status(200)
        .clearCookie("accessToken", cookieOptions)
        .clearCookie("refreshToken", cookieOptions)
        .json(new ApiResponse(200, {}, "User logged out successfully"));
});

const getCurrentUser = asyncHandler(async (req, res) => {
    return res
        .status(200)
        .json(new ApiResponse(200, req.user, "Current user fetched successfully"));
});

// PUBLIC route: POST /verify-email   body: { email, otp }
const verifyEmail = asyncHandler(async (req, res) => {
    const { email, otp } = req.body;

    if (!email || !otp) {
        throw new ApiError(400, "Email and verification code are required");
    }

    const user = await User.findOne({ email });

    if (!user) {
        throw new ApiError(400, "Invalid or expired verification code");
    }

    if (user.isEmailVerified) {
        throw new ApiError(409, "Email is already verified");
    }

    if (user.emailVerificationAttempts >= OTP_MAX_ATTEMPTS) {
        throw new ApiError(
            429,
            "Too many incorrect attempts. Please request a new code."
        );
    }

    const isOtpMatch = user.emailVerificationToken === hashValue(otp);
    const isOtpActive =
        user.emailVerificationExpiry && user.emailVerificationExpiry > Date.now();

    if (!isOtpMatch || !isOtpActive) {
        user.emailVerificationAttempts += 1;
        await user.save({ validateBeforeSave: false });
        throw new ApiError(400, "Invalid or expired verification code");
    }

    user.isEmailVerified = true;
    user.emailVerificationToken = undefined;
    user.emailVerificationExpiry = undefined;
    user.emailVerificationAttempts = 0;
    user.emailVerificationLastSentAt = undefined;

    // validateBeforeSave: false skips schema validation on this save
    await user.save({ validateBeforeSave: false });

    return res
        .status(200)
        .json(
            new ApiResponse(
                200,
                { isEmailVerified: true },
                "Email verified successfully. You can now log in."
            )
        );
});

// PUBLIC route: POST /resend-email-verification   body: { email }
// (public because unverified users cannot log in)
const resendEmailVerification = asyncHandler(async (req, res) => {
    const { email } = req.body;

    if (!email) {
        throw new ApiError(400, "Email is required");
    }

    // Same response whether or not the account exists, so the endpoint
    // cannot be used to find out which emails are registered.
    const genericResponse = new ApiResponse(
        200,
        {},
        "If this email is registered and not yet verified, a new code has been sent."
    );

    const user = await User.findOne({ email });

    if (!user || user.isEmailVerified) {
        return res.status(200).json(genericResponse);
    }

    if (
        user.emailVerificationLastSentAt &&
        Date.now() - user.emailVerificationLastSentAt.getTime() < RESEND_COOLDOWN_MS
    ) {
        const waitSeconds = Math.ceil(
            (RESEND_COOLDOWN_MS - (Date.now() - user.emailVerificationLastSentAt.getTime())) / 1000
        );
        throw new ApiError(
            429,
            `Please wait ${waitSeconds} seconds before requesting a new code`
        );
    }

    const otp = setOtpOnUser(user);
    if (process.env.NODE_ENV !== "production") console.log(`[DEV] OTP for ${user.email}: ${otp}`);
    await user.save({ validateBeforeSave: false });

    try {
        await sendOtpEmail(user, otp);
    } catch (error) {
        console.error("Resend verification email failed:", error);
        throw new ApiError(
            500,
            "Could not send the verification email. Please try again later."
        );
    }

    return res.status(200).json(genericResponse);
});

const refreshAccessToken = asyncHandler(async (req, res) => {
    const incomingRefreshToken = req.cookies?.refreshToken || req.body?.refreshToken;

    if (!incomingRefreshToken) {
        throw new ApiError(401, "Unauthorized access: refresh token is required");
    }

    try {
        const decodedToken = jwt.verify(
            incomingRefreshToken,
            process.env.REFRESH_TOKEN_SECRET
        );

        const user = await User.findById(decodedToken?._id);

        if (!user) {
            throw new ApiError(401, "Unauthorized: user not found");
        }

        if (user.refreshToken !== incomingRefreshToken) {
            throw new ApiError(401, "Refresh token is expired or does not match");
        }

        // generateAccessAndRefreshToken already saves the new refresh token
        const { accessToken, refreshToken: newRefreshToken } =
            await generateAccessAndRefreshToken(user._id);

        return res
            .status(200)
            .cookie("accessToken", accessToken, cookieOptions)
            .cookie("refreshToken", newRefreshToken, cookieOptions)
            .json(
                new ApiResponse(
                    200,
                    { accessToken, refreshToken: newRefreshToken },
                    "Access token refreshed successfully"
                )
            );
    } catch (error) {
        if (error instanceof ApiError) {
            throw error;
        }
        throw new ApiError(401, "Invalid refresh token");
    }
});

const forgetPasswordRequest = asyncHandler(async (req, res) => {
    const { email } = req.body;

    // Same response whether or not the email exists (prevents user enumeration)
    const genericResponse = new ApiResponse(
        200,
        {},
        "If an account with this email exists, a password reset link has been sent."
    );

    const user = await User.findOne({ email });
    if (!user) {
        return res.status(200).json(genericResponse);
    }

    const { unHashedToken, hashedToken, tokenExpiry } = user.generateTemporaryToken();

    user.forgetPasswordToken = hashedToken;
    user.forgetPasswordExpiry = tokenExpiry;

    await user.save({ validateBeforeSave: false });

    try {
        await sendEmail({
            email: user.email,
            subject: "Password reset request",
            mailgenContent: forgotPasswordMailgenContent(
                user.username,
                `${process.env.FORGET_PASSWORD_REDIRECT_URL}/${unHashedToken}`
            ),
        });
    } catch (error) {
        console.error("Password reset email failed:", error);
        user.forgetPasswordToken = undefined;
        user.forgetPasswordExpiry = undefined;
        await user.save({ validateBeforeSave: false });
        throw new ApiError(
            500,
            "Could not send the password reset email. Please try again later."
        );
    }

    return res.status(200).json(genericResponse);
});

const resetForgetPassword = asyncHandler(async (req, res) => {
    const { resetToken } = req.params;
    const { newPassword } = req.body;

    if (!resetToken) {
        throw new ApiError(400, "Reset token is required");
    }

    const hashedToken = hashValue(resetToken);

    const user = await User.findOne({
        forgetPasswordToken: hashedToken,
        forgetPasswordExpiry: { $gt: Date.now() },
    });

    if (!user) {
        // FIX: was status 489 (not a valid HTTP status)
        throw new ApiError(400, "Invalid or expired reset token");
    }

    user.forgetPasswordToken = undefined;
    user.forgetPasswordExpiry = undefined;
    // Log the user out of all sessions after a password reset
    user.refreshToken = undefined;

    // Hashed automatically by the pre-save hook in the user model
    user.password = newPassword;
    await user.save({ validateBeforeSave: false });

    return res
        .status(200)
        .json(new ApiResponse(200, {}, "Password reset successful"));
});

const changeCurrentPassword = asyncHandler(async (req, res) => {
    const { oldPassword, newPassword } = req.body;

    const user = await User.findById(req.user?._id);
    if (!user) {
        throw new ApiError(404, "User not found");
    }

    const isPasswordValid = await user.isPasswordCorrect(oldPassword);
    if (!isPasswordValid) {
        throw new ApiError(400, "Old password is incorrect");
    }

    user.password = newPassword;
    await user.save({ validateBeforeSave: false });

    return res
        .status(200)
        .json(new ApiResponse(200, {}, "Password changed successfully"));
});

export {
    registerUser,
    login,
    logoutUser,
    getCurrentUser,
    verifyEmail,
    resendEmailVerification,
    refreshAccessToken,
    forgetPasswordRequest,
    resetForgetPassword,
    changeCurrentPassword,
};