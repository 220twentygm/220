function hasTrustedVerifiedEmail(user) {
  if (!user || user.emailVerified !== true || typeof user.email !== "string" || !user.email) return false;
  return Array.isArray(user.providerData)
    && user.providerData.some(provider => ["google.com", "password"].includes(provider.providerId));
}

module.exports = { hasTrustedVerifiedEmail };
