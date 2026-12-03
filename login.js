const customerSessionKey = "nasreen_customer_session";
const authForm = document.getElementById("customerAuthForm");
const resetForm = document.getElementById("resetPasswordForm");
const message = document.getElementById("loginMessage");
const emailInput = document.getElementById("customerEmail");
const passwordInput = document.getElementById("customerPassword");
const confirmPasswordInput = document.getElementById("customerConfirmPassword");
const passwordField = document.getElementById("passwordField");
const confirmPasswordField = document.getElementById("confirmPasswordField");
let authMode = "login";
let recoveryAccessToken = "";

function setMessage(text, isError = false) {
    message.textContent = text;
    message.classList.toggle("error", isError);
}

function setMode(mode) {
    authMode = mode;
    const isSignup = mode === "signup";
    const isRecover = mode === "recover";
    const title = document.getElementById("loginTitle");
    const description = document.getElementById("loginDescription");
    const submit = document.getElementById("authSubmit");
    passwordField.hidden = isRecover;
    passwordInput.required = !isRecover;
    passwordInput.autocomplete = isSignup ? "new-password" : "current-password";
    confirmPasswordField.hidden = !isSignup;
    confirmPasswordInput.required = isSignup;
    title.textContent = isSignup ? "Create your account." : isRecover ? "Reset your password." : "Welcome back.";
    description.textContent = isSignup
        ? "Create a Nasreen Fashion account to shop and keep your order history together."
        : isRecover
            ? "We’ll email a secure password reset link if an account exists for this address."
            : "Sign in to shop the collection and revisit your orders.";
    submit.textContent = isSignup ? "CREATE ACCOUNT" : isRecover ? "SEND RESET LINK" : "SIGN IN";
    document.getElementById("toggleAuthMode").hidden = isRecover;
    document.getElementById("forgotPassword").hidden = isSignup || isRecover;
    document.getElementById("toggleAuthMode").textContent = isSignup
        ? "Already have an account? Sign in"
        : "Create an account";
    setMessage("");
}

function saveCustomerSession(session) {
    if (!session || typeof session.access_token !== "string" ||
        typeof session.refresh_token !== "string" || !Number.isFinite(Number(session.expires_in)) ||
        Number(session.expires_in) <= 0) {
        throw new Error("The account service returned an incomplete sign-in.");
    }
    localStorage.setItem(customerSessionKey, JSON.stringify({
        access_token: session.access_token,
        refresh_token: session.refresh_token,
        expires_at: Date.now() + Number(session.expires_in) * 1000
    }));
}

async function requestJSON(path, { method = "POST", body, accessToken } = {}) {
    const response = await fetch(path, {
        method,
        headers: {
            ...(body ? { "Content-Type": "application/json" } : {}),
            ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "The request could not be completed.");
    return result;
}

function continueToStore() {
    window.location.replace("/customer/#my-orders");
}

document.getElementById("toggleAuthMode").addEventListener("click", () => {
    setMode(authMode === "signup" ? "login" : "signup");
});

document.getElementById("forgotPassword").addEventListener("click", () => setMode("recover"));

authForm.addEventListener("submit", async event => {
    event.preventDefault();
    const submit = document.getElementById("authSubmit");
    const email = String(new FormData(authForm).get("email") || "").trim();
    const password = String(new FormData(authForm).get("password") || "");
    const confirmPassword = String(new FormData(authForm).get("confirmPassword") || "");
    if (authMode === "signup" && password !== confirmPassword) {
        setMessage("The passwords do not match.", true);
        return;
    }

    submit.disabled = true;
    setMessage(authMode === "recover" ? "Sending password reset instructions…" : "Securely checking your account…");
    try {
        const path = authMode === "signup"
            ? "/api/customer/auth/signup"
            : authMode === "recover"
                ? "/api/customer/auth/recover"
                : "/api/customer/auth/login";
        const result = await requestJSON(path, {
            body: authMode === "recover" ? { email } : { email, password }
        });
        if (result.session) {
            saveCustomerSession(result.session);
            continueToStore();
            return;
        }
        setMessage(result.message || "Check your email for the next step.");
    } catch (error) {
        setMessage(error.message || "The request could not be completed. Please try again.", true);
    } finally {
        submit.disabled = false;
    }
});

resetForm.addEventListener("submit", async event => {
    event.preventDefault();
    const submit = resetForm.querySelector('[type="submit"]');
    const password = String(new FormData(resetForm).get("password") || "");
    const confirmPassword = String(new FormData(resetForm).get("confirmPassword") || "");
    if (password !== confirmPassword) {
        setMessage("The passwords do not match.", true);
        return;
    }
    if (!recoveryAccessToken) {
        setMessage("Open the password reset link from your email first.", true);
        return;
    }

    submit.disabled = true;
    setMessage("Updating your password…");
    try {
        await requestJSON("/api/customer/auth/password", {
            method: "POST",
            body: { password },
            accessToken: recoveryAccessToken
        });
        recoveryAccessToken = "";
        localStorage.removeItem(customerSessionKey);
        resetForm.hidden = true;
        authForm.hidden = false;
        setMode("login");
        setMessage("Your password has been updated. Sign in with your new Nasreen Fashion password.");
    } catch (error) {
        setMessage(error.message || "The password could not be updated. Please try again.", true);
    } finally {
        submit.disabled = false;
    }
});

const callbackParams = new URLSearchParams(window.location.hash.slice(1) || window.location.search.slice(1));
const callbackError = callbackParams.get("error_description");
const callbackAccessToken = callbackParams.get("access_token");
const callbackRefreshToken = callbackParams.get("refresh_token");
const callbackType = callbackParams.get("type");

if (callbackError) {
    window.history.replaceState(null, "", window.location.pathname);
    setMessage(callbackError, true);
} else if (callbackType === "recovery" && callbackAccessToken) {
    recoveryAccessToken = callbackAccessToken;
    authForm.hidden = true;
    resetForm.hidden = false;
    document.getElementById("loginTitle").textContent = "Choose a new password.";
    document.getElementById("loginDescription").textContent = "Set a new password for your Nasreen Fashion account.";
    window.history.replaceState(null, "", window.location.pathname);
} else if (callbackAccessToken && callbackRefreshToken) {
    try {
        saveCustomerSession({
            access_token: callbackAccessToken,
            refresh_token: callbackRefreshToken,
            expires_in: callbackParams.get("expires_in") || 3600
        });
        window.history.replaceState(null, "", window.location.pathname);
        continueToStore();
    } catch (error) {
        window.history.replaceState(null, "", window.location.pathname);
        setMessage(error.message, true);
    }
} else if (localStorage.getItem(customerSessionKey)) {
    continueToStore();
}

document.getElementById("toggleAuthMode").addEventListener("click", () => {
    passwordInput.value = "";
    confirmPasswordInput.value = "";
});
