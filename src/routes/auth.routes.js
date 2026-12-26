import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import {
    logoutUser,
    login,
    registerUser,
    refreshAccessToken,
    getCurrentUser,
    changeCurrentPassword,
    verifyEmail,
    resendEmailVerification,
    forgetPasswordRequest,
    resetForgetPassword,
} from "../controllers/auth.controllers.js";

import { validateRequest } from "../middlewares/validator.middleware.js";
import {
    userLoginValidator,
    userRegisterValidator,
    userChangeCurrentPasswordValidator,
    userForgetPasswordValidator,
    userResetForgetPasswordValidator,
    userVerifyEmailValidator,
    userResendEmailVerificationValidator,
} from "../validators/index.js";

import { verifyJWT } from "../middlewares/auth.middleware.js";

const router = Router();

// ---------- Rate limiters ----------
// NOTE: when deployed behind a proxy (Render, Railway, Nginx, etc.) add
//   app.set("trust proxy", 1);
// in app.js, otherwise every user appears to have the proxy's IP.
const createLimiter = (windowMinutes, max, message) =>
    rateLimit({
        windowMs: windowMinutes * 60 * 1000,
        max,
        standardHeaders: true,
        legacyHeaders: false,
        message: { statusCode: 429, success: false, message },
    });

const authLimiter = createLimiter(15, 20, "Too many requests. Please try again later.");
const loginLimiter = createLimiter(15, 10, "Too many login attempts. Please try again in 15 minutes.");
const otpLimiter = createLimiter(15, 10, "Too many verification attempts. Please try again in 15 minutes.");
const resendLimiter = createLimiter(15, 5, "Too many code requests. Please try again in 15 minutes.");

// ---------- Unsecured routes ----------
router.route("/register").post(authLimiter, userRegisterValidator(), validateRequest, registerUser);
router.route("/login").post(loginLimiter, userLoginValidator(), validateRequest, login);

// OTP email verification (public: unverified users cannot log in)
router.route("/verify-email").post(otpLimiter, userVerifyEmailValidator(), validateRequest, verifyEmail);
router.route("/resend-email-verification").post(resendLimiter, userResendEmailVerificationValidator(), validateRequest, resendEmailVerification);

router.route("/refresh-token").post(refreshAccessToken);
// Renamed from /forget-password to match the PRD and the frontend
router.route("/forgot-password").post(authLimiter, userForgetPasswordValidator(), validateRequest, forgetPasswordRequest);
router.route("/reset-password/:resetToken").post(authLimiter, userResetForgetPasswordValidator(), validateRequest, resetForgetPassword);

// ---------- Secured routes ----------
router.route("/logout").post(verifyJWT, logoutUser);
router.route("/current-user").get(verifyJWT, getCurrentUser);
router.route("/change-password").post(verifyJWT, userChangeCurrentPasswordValidator(), validateRequest, changeCurrentPassword);

export default router;
