# Auth

Email + password accounts with scrypt hashing (`@socialflow/shared` crypto),
HS256 access tokens (15 min) and opaque rotating refresh tokens stored hashed in
the `sessions` table. Endpoints: POST /v1/auth/register, /login, /refresh, /logout.

TODO before production: email verification, 2FA, password reset, account lockout.
