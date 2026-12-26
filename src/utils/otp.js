import crypto from "crypto";

const generateOtp = () => {
  const otp = crypto.randomInt(100000, 1000000).toString(); // 6 digits
  const hashedOtp = crypto.createHash("sha256").update(otp).digest("hex");
  return { otp, hashedOtp };
};