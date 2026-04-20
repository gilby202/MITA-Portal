import { Router, type IRouter } from "express";
import healthRouter from "./health";
import portalRouter from "./portal";
import storageRouter from "./storage";

const router: IRouter = Router();

router.use(healthRouter);
router.use(storageRouter);
router.use(portalRouter);

export default router;
