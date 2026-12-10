# civic-resolve-api
RESTful API for managing citizen complaints and civic issues with: • Complaint tracking and status management • Automated SLA rules and escalation workflows • Role-based access control (RBAC) • Multi-department support • Real-time notifications • Analytics and reporting • Media upload support (Cloudinary integration) • Secure authentication

## Run the API

Create a `.env` file in the project root and set `MONGO_URI` and optionally `PORT`:

```env
# Local MongoDB
MONGO_URI=mongodb://127.0.0.1:27017/civic-resolve
PORT=5000
```

For MongoDB Atlas, use the connection string from your Atlas cluster instead:

```env
MONGO_URI=mongodb+srv://<database-user>:<url-encoded-password>@<cluster-host>/civic-resolve?retryWrites=true&w=majority
PORT=5000
```

Keep `.env` out of source control. For Atlas, create a database user with only the required database permissions and allow the API host in the Atlas network access list.

Start the backend from this directory:

```sh
npm install
npm start
```

The server connects to MongoDB before listening. Check `http://localhost:5000/health` for the API and database connection status.

## Authentication

Copy `.env.example` values into `.env`, generate different random access/refresh secrets, and set `CLIENT_ORIGIN` to the React app origin. In production, use HTTPS and `COOKIE_SECURE=true`.

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/auth/signup` | Register a citizen; public role assignment is rejected |
| POST | `/api/auth/login` | Sign in any active account; sets HttpOnly access and refresh cookies |
| POST | `/api/auth/refresh` | Rotate the refresh token and issue a new access token |
| POST | `/api/auth/logout` | Revoke the current token family and clear cookies |
| GET | `/api/auth/me` | Return the authenticated user's safe profile |

Send cookies with browser requests using `credentials: "include"` (or `withCredentials: true` in Axios). Postman stores the returned cookies in its cookie jar; do not copy tokens into localStorage.
