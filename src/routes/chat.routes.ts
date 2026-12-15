import { Router } from "express";
import type { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { z } from "zod";

import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { firestore } from "../lib/firebase";

const chatRoutes = Router();

// Validate incoming request
const createChatSchema = z.object({
  userAId: z.string().uuid("Invalid userAId"),
  userBId: z.string().uuid("Invalid userBId"),
});

// POST /chat/create
chatRoutes.post("/create", async (req: Request, res: Response) => {
  try {
    // 1. Validate request body
    const validation = createChatSchema.safeParse(req.body);

    if (!validation.success) {
      return res.status(400).json({
        success: false,
        message: "Validation failed",
        errors: validation.error.issues,
      });
    }

    const { userAId, userBId } = validation.data;

    // 2. A user cannot create a chat with themselves
    if (userAId === userBId) {
      return res.status(400).json({
        success: false,
        message: "You cannot create a chat with yourself",
      });
    }

    // 3. Check whether both users exist
    const users = await prisma.user.findMany({
      where: {
        id: {
          in: [userAId, userBId],
        },
      },
      select: {
        id: true,
      },
    });

    if (users.length !== 2) {
      return res.status(404).json({
        success: false,
        message: "One or both users do not exist",
      });
    }

    // 4. Sort IDs to make the lookup order-independent
    const participantIds = [userAId, userBId].sort();

    // 5. Find an existing one-to-one chat
    const existingChat = await prisma.chat.findFirst({
      where: {
        isGroup: false,
        chatParticipants: {
          every: {
            userId: {
              in: participantIds,
            },
          },
        },
      },
      include: {
        chatParticipants: {
          include: {
            user: {
              select: {
                id: true,
                name: true,
                email: true,
              },
            },
          },
        },
      },
    });

    // 6. Make sure the existing chat has exactly two participants
    if (
      existingChat &&
      existingChat.chatParticipants.length === 2
    ) {
      return res.status(200).json({
        success: true,
        message: "Chat already exists",
        data: {
          chatId: existingChat.id,
          isExisting: true,
          participants: existingChat.chatParticipants,
        },
      });
    }

    // 7. Create a new chat and its participants atomically
    const chat = await prisma.chat.create({
      data: {
        isGroup: false,
        chatParticipants: {
          create: participantIds.map((userId) => ({
            userId,
          })),
        },
      },
      include: {
        chatParticipants: {
          include: {
            user: {
              select: {
                id: true,
                name: true,
                email: true,
              },
            },
          },
        },
      },
    });

    // 8. Return the new chat
    return res.status(201).json({
      success: true,
      message: "Chat created successfully",
      data: {
        chatId: chat.id,
        isExisting: false,
        chatParticipants: chat.chatParticipants,
      },
    });

  } catch (error) {
    console.error("Create chat error:", error);

    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
});


const sendMessageSchema = z.object({
  senderId: z.string().uuid("Invalid sender ID"),
  text: z.string().trim().min(1, "Message cannot be empty").max(5000),
});

// POST /chat/:chatId/message/send
chatRoutes.post(
  "/:chatId/message/send",
  async (req: Request, res: Response) => {
    try {
      // 1. Validate request body

      const validation = sendMessageSchema.safeParse(req.body);

      // Stop if validation fails
      if (!validation.success) {
        return res.status(400).json({
          success: false,
          message: "Validation failed",
          errors: validation.error.issues,
        });
      }

      // Now TypeScript knows validation.data exists
      const { senderId, text } = validation.data;


      const chatIdParam = req.params.chatId;

      // Ensure chatId is a single string
      if (
        typeof chatIdParam !== "string" ||
        !z.string().uuid().safeParse(chatIdParam).success
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid chat ID",
        });
      }

      // TypeScript now knows chatId is a string
      const chatId: string = chatIdParam;


      // 2. Validate chat ID
      if (!z.string().uuid().safeParse(chatId).success) {
        return res.status(400).json({
          success: false,
          message: "Invalid chat ID",
        });
      }

      // 3. Find chat and its participants in PostgreSQL
      const chat = await prisma.chat.findUnique({
        where: {
          id: chatId,
        },
        include: {
          chatParticipants: {
            select: {
              userId: true,
            },
          },
        },
      });

      if (!chat) {
        return res.status(404).json({
          success: false,
          message: "Chat not found",
        });
      }

      // 4. Check whether sender belongs to this chat
      const isParticipant = chat?.chatParticipants.some(
        (participant) => participant.userId === senderId
      );

      if (!isParticipant) {
        return res.status(403).json({
          success: false,
          message: "You are not a participant of this chat",
        });
      }

      // 5. Generate a Firestore message document ID
      const messageRef = firestore
        .collection("chats")
        .doc(chatId)
        .collection("messages")
        .doc();

      // 6. Save message in Firestore
      await messageRef.set({
        senderId,
        text,
        createdAt: FieldValue.serverTimestamp(),
      });

      // 7. Read back the saved message
      const savedMessage = await messageRef.get();
      const messageData = savedMessage.data();

      // 8. Update chat's last message time in PostgreSQL
      await prisma.chat.update({
        where: {
          id: chatId,
        },
        data: {
          lastMessageAt: new Date(),
        },
      });

      // 9. Return response
      return res.status(201).json({
        success: true,
        message: "Message sent successfully",
        data: {
          messageId: messageRef.id,
          chatId,
          senderId,
          text,
          createdAt:
            messageData?.createdAt instanceof Timestamp
              ? messageData.createdAt.toDate().toISOString()
              : null,
        },
      });

    } catch (error) {
      console.error("Send message error:", error);

      return res.status(500).json({
        success: false,
        message: "Failed to send message",
      });
    }
  }
);



const getMessagesQuerySchema = z.object({
  // Temporary requester identity until authentication is implemented
  userId: z.string().uuid("Invalid user ID"),

  limit: z.coerce.number().int().min(1).max(100).default(50),

  cursor: z.string().min(1).optional(),
});

// GET /chat/:chatId/messages?userId=...&limit=50&cursor=...
chatRoutes.get(
  "/:chatId/messages",
  async (req: Request, res: Response) => {
    try {
      // 1. Validate chat ID
      const chatIdParam = req.params.chatId;

      if (
        typeof chatIdParam !== "string" ||
        !z.string().uuid().safeParse(chatIdParam).success
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid chat ID",
        });
      }

      const chatId: string = chatIdParam;

      // 2. Validate query parameters
      const validation = getMessagesQuerySchema.safeParse(req.query);

      if (!validation.success) {
        return res.status(400).json({
          success: false,
          message: "Invalid query parameters",
          errors: validation.error.issues,
        });
      }

      const { userId, limit, cursor } = validation.data;

      // 3. Find chat and participants in PostgreSQL
      const chat = await prisma.chat.findUnique({
        where: { id: chatId },
        include: {
          chatParticipants: {
            select: { userId: true },
          },
        },
      });

      if (!chat) {
        return res.status(404).json({
          success: false,
          message: "Chat not found",
        });
      }

      // 4. Check requester is a chat participant
      const isParticipant = chat.chatParticipants.some(
        (participant) => participant.userId === userId
      );

      if (!isParticipant) {
        return res.status(403).json({
          success: false,
          message: "You are not a participant of this chat",
        });
      }

      // 5. Reference this chat's Firestore messages
      const messagesRef = firestore
        .collection("chats")
        .doc(chatId)
        .collection("messages");

      // 6. Build the Firestore query
      let messagesQuery = messagesRef
        .orderBy("createdAt", "asc")
        .limit(limit + 1);

      // 7. Apply cursor if provided
      if (cursor) {
        const cursorSnapshot = await messagesRef.doc(cursor).get();

        if (!cursorSnapshot.exists) {
          return res.status(400).json({
            success: false,
            message: "Invalid message cursor",
          });
        }

        messagesQuery = messagesQuery.startAfter(cursorSnapshot);
      }

      // 8. Fetch messages
      const snapshot = await messagesQuery.get();

      // Fetch one extra document to determine whether another page exists
      const hasMore = snapshot.docs.length > limit;

      const pageDocs = snapshot.docs.slice(0, limit);

      // 9. Format Firestore documents for API response
      const messages = pageDocs.map((doc) => {
        const data = doc.data();

        return {
          messageId: doc.id,
          senderId: data.senderId,
          text: data.text,
          createdAt:
            data.createdAt instanceof Timestamp
              ? data.createdAt.toDate().toISOString()
              : null,
        };
      });

      // 10. Return messages and next cursor
      const nextCursor =
        hasMore && pageDocs.length > 0
          ? pageDocs[pageDocs.length - 1]?.id ?? null
          : null;

      return res.status(200).json({
        success: true,
        message: "Messages retrieved successfully",
        data: {
          chatId,
          messages,
          pagination: {
            limit,
            hasMore,
            nextCursor,
          },
        },
      });
    } catch (error) {
      console.error("Get messages error:", error);

      return res.status(500).json({
        success: false,
        message: "Failed to retrieve messages",
      });
    }
  }
);



const markReadSchema = z.object({
  userId: z.string().uuid("Invalid user ID"),
});


chatRoutes.post(
  "/:chatId/message/:messageId/read",
  async (req: Request, res: Response) => {
    try {
      // 1. Validate chat ID
      const chatIdParam = req.params.chatId;

      if (
        typeof chatIdParam !== "string" ||
        !z.string().uuid().safeParse(chatIdParam).success
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid chat ID",
        });
      }

      const chatId = chatIdParam;

      // 2. Validate message ID
      const messageIdParam = req.params.messageId;

      if (
        typeof messageIdParam !== "string" ||
        messageIdParam.trim().length === 0
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid message ID",
        });
      }

      const messageId = messageIdParam;

      // 3. Validate request body
      const validation = markReadSchema.safeParse(req.body);

      if (!validation.success) {
        return res.status(400).json({
          success: false,
          message: "Validation failed",
          errors: validation.error.issues,
        });
      }

      const { userId } = validation.data;

      // 4. Check chat exists and user belongs to it
      const chat = await prisma.chat.findUnique({
        where: { id: chatId },
        include: {
          chatParticipants: {
            select: { userId: true },
          },
        },
      });

      if (!chat) {
        return res.status(404).json({
          success: false,
          message: "Chat not found",
        });
      }

      const isParticipant = chat.chatParticipants.some(
        (participant) => participant.userId === userId
      );

      if (!isParticipant) {
        return res.status(403).json({
          success: false,
          message: "You are not a participant of this chat",
        });
      }

      // 5. Get message from Firestore
      const messageRef = firestore
        .collection("chats")
        .doc(chatId)
        .collection("messages")
        .doc(messageId);

      const messageSnapshot = await messageRef.get();

      if (!messageSnapshot.exists) {
        return res.status(404).json({
          success: false,
          message: "Message not found",
        });
      }

      // 6. Don't allow a sender to mark their own message as read
      const message = messageSnapshot.data();

      if (message?.senderId === userId) {
        return res.status(400).json({
          success: false,
          message: "You cannot mark your own message as read",
        });
      }

      // 7. Create or update the read receipt
      const readReceiptRef = messageRef
        .collection("readReceipts")
        .doc(userId);

      await readReceiptRef.set(
        {
          userId,
          readAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      // 8. Return response
      return res.status(200).json({
        success: true,
        message: "Message marked as read",
        data: {
          chatId,
          messageId,
          userId,
          read: true,
        },
      });
    } catch (error) {
      console.error("Mark message read error:", error);

      return res.status(500).json({
        success: false,
        message: "Failed to mark message as read",
      });
    }
  }
);



export default chatRoutes;
