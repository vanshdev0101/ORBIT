import { useState, FormEvent } from "react";
import { useRouter } from "next/router";
import Head from "next/head";
import { login, register, ApiValidationError } from "../lib/api";

type Mode = "signin" | "signup";

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("signin");
  const [orgName, setOrgName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function switchMode(next: Mode) {
    setMode(next);
    setFieldErrors({});
    setFormError(null);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setFormError(null);
    setFieldErrors({});
    try {
      if (mode === "signin") {
        await login(email, password);
      } else {
        await register(orgName, email, password);
      }
      router.push("/");
    } catch (err) {
      const validationErr = err as ApiValidationError;
      if (validationErr.details?.length) {
        const mapped: Record<string, string> = {};
        for (const d of validationErr.details) mapped[d.path] = d.message;
        setFieldErrors(mapped);
      } else {
        setFormError((err as Error).message);
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Head>
        <title>Sign in — Orbit</title>
      </Head>
      <div className="auth-page">
        <div className="auth-card">
          <div className="auth-logo">
            <div className="auth-logo-icon">◆</div>
            <span>Orbit</span>
          </div>

          <div className="auth-tabs">
            <div
              className={`auth-tab ${mode === "signin" ? "active" : ""}`}
              onClick={() => switchMode("signin")}
            >
              Sign in
            </div>
            <div
              className={`auth-tab ${mode === "signup" ? "active" : ""}`}
              onClick={() => switchMode("signup")}
            >
              Create account
            </div>
          </div>

          {formError && <div className="auth-error">{formError}</div>}

          <form onSubmit={handleSubmit} className="auth-form">
            {mode === "signup" && (
              <div className="auth-field">
                <label>Team name</label>
                <input
                  type="text"
                  placeholder="Acme engineering"
                  value={orgName}
                  onChange={(e) => setOrgName(e.target.value)}
                  required
                />
                {fieldErrors.orgName && <span className="auth-field-error">{fieldErrors.orgName}</span>}
              </div>
            )}

            <div className="auth-field">
              <label>Email</label>
              <input
                type="email"
                placeholder="you@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
              {fieldErrors.email && <span className="auth-field-error">{fieldErrors.email}</span>}
            </div>

            <div className="auth-field">
              <label>Password</label>
              <input
                type="password"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={8}
              />
              {fieldErrors.password && <span className="auth-field-error">{fieldErrors.password}</span>}
            </div>

            <button type="submit" className="auth-submit" disabled={submitting}>
              {submitting ? "Please wait…" : mode === "signin" ? "Sign in" : "Create account"}
              {!submitting && <span className="auth-arrow">→</span>}
            </button>

            <p className="auth-footer">
              {mode === "signin" ? "Don't have an account? " : "Already have an account? "}
              <span onClick={() => switchMode(mode === "signin" ? "signup" : "signin")}>
                {mode === "signin" ? "Create one" : "Sign in"}
              </span>
            </p>
          </form>
        </div>
      </div>

      <style jsx>{`
        .auth-page {
          min-height: 100vh;
          display: flex;
          align-items: center;
          justify-content: center;
          background: var(--ob-steel);
        }
        @media (prefers-color-scheme: dark) {
          .auth-page {
            background: var(--ob-coffee);
          }
        }
        .auth-card {
          width: 360px;
          background: var(--panel);
          border: 1px solid var(--border);
          border-radius: 12px;
          padding: 28px;
        }
        .auth-logo {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
          margin-bottom: 24px;
        }
        .auth-logo-icon {
          width: 26px;
          height: 26px;
          border-radius: 8px;
          background: var(--ob-rose);
          color: var(--ob-coffee);
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 13px;
        }
        .auth-logo span {
          font-weight: 600;
          font-size: 16px;
          color: var(--text);
        }
        .auth-tabs {
          display: flex;
          background: var(--panel-raised);
          border-radius: 8px;
          padding: 3px;
          margin-bottom: 20px;
        }
        .auth-tab {
          flex: 1;
          text-align: center;
          padding: 8px 0;
          font-size: 13px;
          font-weight: 500;
          color: var(--text-muted);
          border-radius: 6px;
          cursor: pointer;
        }
        .auth-tab.active {
          background: var(--panel);
          color: var(--ob-blue);
        }
        .auth-form {
          display: flex;
          flex-direction: column;
          gap: 14px;
        }
        .auth-field label {
          font-size: 13px;
          color: var(--text-muted);
          display: block;
          margin-bottom: 4px;
        }
        .auth-field input {
          width: 100%;
          height: 38px;
          padding: 0 12px;
          border-radius: 6px;
          border: 1px solid var(--border);
          background: var(--panel-raised);
          color: var(--text);
          font-size: 14px;
          font-family: var(--font-sans);
        }
        .auth-field input:focus {
          outline: none;
          border-color: var(--ob-blue);
        }
        .auth-field-error {
          display: block;
          color: var(--status-failed);
          font-size: 12px;
          margin-top: 4px;
        }
        .auth-error {
          background: rgba(161, 61, 61, 0.1);
          border: 1px solid var(--status-failed);
          color: var(--status-failed);
          padding: 8px 12px;
          border-radius: 6px;
          font-size: 12px;
          margin-bottom: 16px;
        }
        .auth-submit {
          margin-top: 4px;
          height: 40px;
          border: none;
          border-radius: 6px;
          background: var(--ob-blue);
          color: #ffffff;
          font-size: 14px;
          font-weight: 600;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
        }
        .auth-submit:disabled {
          opacity: 0.7;
          cursor: default;
        }
        .auth-arrow {
          font-size: 15px;
        }
        .auth-footer {
          font-size: 12px;
          color: var(--text-muted);
          text-align: center;
          margin: 4px 0 0;
        }
        .auth-footer span {
          color: var(--ob-blue);
          cursor: pointer;
          font-weight: 600;
        }
      `}</style>
    </>
  );
}
