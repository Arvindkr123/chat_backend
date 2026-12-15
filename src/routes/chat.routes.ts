import { Router } from "express";
import {
  addGroupParticipants,
  createChat,
  createGroup,
  deleteMessage,
  editMessage,
  getMessages,
  markMessageRead,
  removeGroupParticipant,
  sendMessage,
  updateLastSeen,
} from "../controllers/chat.controller";

const chatRoutes = Router();

chatRoutes.post("/create", createChat);
chatRoutes.post("/:chatId/message/send", sendMessage);
chatRoutes.get("/:chatId/messages", getMessages);
chatRoutes.post("/:chatId/message/:messageId/read", markMessageRead);
chatRoutes.post("/:chatId/lastseen", updateLastSeen);
chatRoutes.post("/group/create", createGroup);
chatRoutes.post("/:chatId/participants", addGroupParticipants);
chatRoutes.delete("/:chatId/participants/:participantId", removeGroupParticipant);
chatRoutes.patch("/:chatId/message/:messageId", editMessage);
chatRoutes.delete("/:chatId/message/:messageId", deleteMessage);

export default chatRoutes;
