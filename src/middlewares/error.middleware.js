import { ApiError } from "../utils/api-error.js";

// 404 for any route that does not exist (register BEFORE errorHandler)
export const notFoundHandler = (req, res, next) => {
    next(new ApiError(404, `Route not found: ${req.method} ${req.originalUrl}`));
};

// Central error handler: always answers with JSON in the same shape as ApiResponse
// { statusCode, data, message, success, errors }
// Must be registered LAST, after all routes, and must have 4 parameters.
export const errorHandler = (err, req, res, next) => {
    let statusCode = err.statusCode || err.status || 500;
    let message = err.message || "Something went wrong";
    let errors = Array.isArray(err.errors) ? err.errors : [];

    // Mongo duplicate key (e.g. two accounts with the same email or username)
    if (err.code === 11000) {
        statusCode = 409;
        const field = Object.keys(err.keyValue || {})[0];
        message = field ? `A user with this ${field} already exists` : "Duplicate value";
    }

    // Mongoose schema validation error
    if (err.name === "ValidationError" && err.errors && !Array.isArray(err.errors)) {
        statusCode = 400;
        errors = Object.values(err.errors).map((e) => ({ [e.path]: e.message }));
        message = "Received data is not valid";
    }

    // Bad ObjectId etc.
    if (err.name === "CastError") {
        statusCode = 400;
        message = `Invalid ${err.path}`;
    }

    // File upload problems from multer (too large, too many files, wrong field name)
    if (err.name === "MulterError") {
        statusCode = err.code === "LIMIT_FILE_SIZE" ? 413 : 400;
        const multerMessages = {
            LIMIT_FILE_SIZE: "File is too large",
            LIMIT_FILE_COUNT: "Too many files uploaded",
            LIMIT_UNEXPECTED_FILE: "Unexpected file field in the upload",
        };
        message = multerMessages[err.code] || err.message;
    }

    // JWT problems
    if (err.name === "TokenExpiredError") {
        statusCode = 401;
        message = "Session expired. Please log in again.";
    } else if (err.name === "JsonWebTokenError") {
        statusCode = 401;
        message = "Invalid token";
    }

    // Do not leak internal details for unexpected server errors in production
    if (statusCode >= 500) {
        console.error(err);
        if (process.env.NODE_ENV === "production" && !(err instanceof ApiError)) {
            message = "Something went wrong on our side. Please try again later.";
            errors = [];
        }
    }

    return res.status(statusCode).json({
        statusCode,
        data: null,
        message,
        success: false,
        errors,
        ...(process.env.NODE_ENV !== "production" && statusCode >= 500 ? { stack: err.stack } : {}),
    });
};