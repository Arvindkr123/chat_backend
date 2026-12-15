import { Router } from "express";
import { createUser, getUserChats } from "../controllers/user.controller";

const router = Router();

router.post("/", createUser);
router.get("/:userId/chats", getUserChats);

export default router;
