const messages = {
  "auth/account-exists-with-different-credential": "An account with this email already uses a different sign-in method. Sign in with that method first; Google has not been linked.",
  "auth/cancelled-popup-request": "Another sign-in window is already open. Complete it or try again.",
  "auth/credential-already-in-use": "This sign-in method is already linked to another account.",
  "auth/email-already-in-use": "An account with this email already exists. Sign in instead or use another email.",
  "auth/email-not-verified": "Verification is still pending. Open the verification link in your inbox, then try again.",
  "auth/expired-action-code": "This password reset link has expired. Request a new one.",
  "auth/invalid-action-code": "This password reset link is invalid or has already been used. Request a new one.",
  "auth/invalid-credential": "The email or password doesn't match an account. Check your details or use Forgot password.",
  "auth/invalid-email": "Enter a valid email address.",
  "auth/missing-email": "Enter your email address.",
  "auth/missing-password": "Enter your password.",
  "auth/network-request-failed": "We couldn't reach the sign-in service. Check your internet connection and try again.",
  "auth/operation-not-allowed": "This sign-in method isn't enabled for this store yet. Contact the store administrator.",
  "auth/over-quota": "The sign-in service is temporarily busy. Please try again later.",
  "auth/popup-blocked": "Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.",
  "auth/popup-closed-by-user": "Google sign-in was cancelled. Try again when you're ready.",
  "auth/too-many-requests": "There have been too many attempts. Wait a few minutes before trying again.",
  "auth/unauthorized-domain": "This website isn't authorized to sign in yet. Contact the store administrator.",
  "auth/unauthorized-continue-uri": "This website address isn't authorized for verification links. Contact the store administrator.",
  "auth/invalid-continue-uri": "The verification return address is invalid. Contact the store administrator.",
  "auth/user-disabled": "This account has been disabled. Contact the store administrator.",
  "auth/user-not-found": "The email or password doesn't match an account. Check your details or use Forgot password.",
  "auth/weak-password": "Choose a stronger password with at least 6 characters.",
  "auth/wrong-password": "The email or password doesn't match an account. Check your details or use Forgot password.",
  "permission-denied": "You don't have permission to view or change this information. Sign in with an authorized account or contact the store administrator.",
  "unauthenticated": "Your session has expired. Sign in again and try once more.",
  "invalid-argument": "Some details are missing or invalid. Check the form and try again.",
  "failed-precondition": "This action can't be completed yet. Check the required details or contact the store administrator.",
  "not-found": "The item you requested couldn't be found. It may have been removed.",
  "already-exists": "That record already exists. Refresh the page and try again.",
  "unavailable": "The store service is temporarily unavailable. Check your connection and try again shortly.",
  "deadline-exceeded": "The request took too long. Check your connection and try again.",
  "aborted": "The request couldn't be completed because the store changed. Refresh and try again.",
  "resource-exhausted": "The store is busy or has reached a temporary limit. Please try again later."
};

const knownCallableCodes = new Set([
  "functions/already-exists",
  "functions/failed-precondition",
  "functions/invalid-argument",
  "functions/not-found",
  "functions/permission-denied",
  "functions/resource-exhausted",
  "functions/deadline-exceeded",
  "functions/aborted",
  "functions/unavailable",
  "functions/unauthenticated"
]);

export function errorMessageForUser(error) {
  const code = typeof error?.code === "string" ? error.code.toLowerCase() : "";
  if (code.startsWith("functions/")) {
    if (knownCallableCodes.has(code) && typeof error.message === "string" && error.message.trim()) return error.message;
    return messages[code.slice("functions/".length)] || "We couldn't complete that request. Please try again shortly.";
  }
  if (messages[code]) return messages[code];
  if (!code && error?.name === "Error" && typeof error.message === "string" && error.message.trim()) return error.message;
  return "We couldn't complete that request. Check your connection and try again. If the problem continues, contact the store.";
}
