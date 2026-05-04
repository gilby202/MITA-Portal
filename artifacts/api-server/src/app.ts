import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import cookieParser from "cookie-parser";
import { clerkMiddleware } from "@clerk/express";
import router from "./routes";
import { logger } from "./lib/logger";
import { CLERK_PROXY_PATH, clerkProxyMiddleware } from "./middlewares/clerkProxyMiddleware";

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);

app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());
app.use(cors({ credentials: true, origin: true }));
app.use(cookieParser());
app.use(express.json({ limit: "25mb" }));
app.use(express.urlencoded({ extended: true }));

// EventSource cannot set custom HTTP headers, so the Clerk Bearer token and
// x-company-code that customFetch attaches on every other request are not
// available to the SSE channel. Without this shim, /api/notifications/stream
// would always 401 in dev (Clerk's __session cookie lives on a different
// domain) and the realtime notifications indicator would loop forever in
// "reconnecting".
//
// We accept these values as query params on the SSE URL and promote them to
// the equivalent headers BEFORE clerkMiddleware runs — clerkMiddleware
// inspects the request once and caches the result, so the header has to be
// in place by then. Scoped tightly to the SSE route so other endpoints
// continue to require the real headers.
app.use("/api/notifications/stream", (req, _res, next) => {
  const token = typeof req.query.token === "string" ? req.query.token : null;
  if (token && !req.headers["authorization"]) {
    req.headers["authorization"] = `Bearer ${token}`;
  }
  const companyCode =
    typeof req.query.companyCode === "string" ? req.query.companyCode : null;
  if (companyCode && !req.headers["x-company-code"]) {
    req.headers["x-company-code"] = companyCode;
  }
  next();
});

app.use(clerkMiddleware());
app.use("/api", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  next();
});
app.use("/api", router);

export default app;
