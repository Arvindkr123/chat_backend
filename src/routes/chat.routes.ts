import { Router } from "express";
import {
  createChat,
  getMessages,
  markMessageRead,
  sendMessage,
  updateLastSeen,
} from "../controllers/chat.controller";

const chatRoutes = Router();

chatRoutes.post("/create", createChat);
chatRoutes.post("/:chatId/message/send", sendMessage);
chatRoutes.get("/:chatId/messages", getMessages);
chatRoutes.post("/:chatId/message/:messageId/read", markMessageRead);
chatRoutes.post("/:chatId/lastseen", updateLastSeen);

export default chatRoutes;
