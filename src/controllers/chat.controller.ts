import type { Request, Response } from "express";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { z } from "zod";
import { firestore } from "../lib/firebase";
import { prisma } from "../lib/prisma";

const createChatSchema = z.object({
  userAId: z.string().uuid("Invalid userAId"),
  userBId: z.string().uuid("Invalid userBId"),
});

const sendMessageSchema = z.object({
  senderId: z.string().uuid("Invalid sender ID"),
  text: z.string().trim().min(1, "Message cannot be empty").max(5000),
});

const getMessagesQuerySchema = z.object({
  userId: z.string().uuid("Invalid user ID"),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).optional(),
});

const markReadSchema = z.object({
  userId: z.string().uuid("Invalid user ID"),
});

const updateLastSeenSchema = z.object({
  userId: z.string().uuid("Invalid user ID"),
  messageId: z.string().trim().min(1, "Message ID is required"),
});

const createGroupSchema = z.object({
  creatorId: z.string().uuid("Invalid creator ID"),
  participantIds: z.array(z.string().uuid("Invalid participant ID"))
    .min(2, "A group chat requires at least two additional participants")
    .max(99, "A group chat can contain at most 100 participants"),
});

const manageParticipantsSchema = z.object({
  requesterId: z.string().uuid("Invalid requester ID"),
  participantIds: z.array(z.string().uuid("Invalid participant ID"))
    .min(1, "At least one participant is required")
    .max(100),
});

const removeParticipantSchema = z.object({
  requesterId: z.string().uuid("Invalid requester ID"),
});

const editMessageSchema = z.object({
  senderId: z.string().uuid("Invalid sender ID"),
  text: z.string().trim().min(1, "Message cannot be empty").max(5000),
});

const deleteMessageSchema = z.object({
  senderId: z.string().uuid("Invalid sender ID"),
});

function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && z.string().uuid().safeParse(value).success;
}

async function getParticipantChat(chatId: string) {
  return prisma.chat.findUnique({
    where: { id: chatId },
    include: {
      chatParticipants: {
        select: { userId: true },
      },
    },
  });
}

export async function createChat(req: Request, res: Response) {
  try {
    const validation = createChatSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({
        success: false,
        message: "Validation failed",
        errors: validation.error.issues,
      });
    }

    const { userAId, userBId } = validation.data;
    if (userAId === userBId) {
      return res.status(400).json({
        success: false,
        message: "You cannot create a chat with yourself",
      });
    }

    const users = await prisma.user.findMany({
      where: { id: { in: [userAId, userBId] } },
      select: { id: true },
    });

    if (users.length !== 2) {
      return res.status(404).json({
        success: false,
        message: "One or both users do not exist",
      });
    }

    const participantIds = [userAId, userBId].sort();
    const existingChat = await prisma.chat.findFirst({
      where: {
        isGroup: false,
        chatParticipants: {
          every: {
            userId: { in: participantIds },
          },
        },
      },
      include: {
        chatParticipants: {
          include: {
            user: {
              select: { id: true, name: true, email: true },
            },
          },
        },
      },
    });

    if (existingChat && existingChat.chatParticipants.length === 2) {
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

    const chat = await prisma.chat.create({
      data: {
        isGroup: false,
        chatParticipants: {
          create: participantIds.map((userId) => ({ userId })),
        },
      },
      include: {
        chatParticipants: {
          include: {
            user: {
              select: { id: true, name: true, email: true },
            },
          },
        },
      },
    });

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
}

export async function sendMessage(req: Request, res: Response) {
  try {
    const validation = sendMessageSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({
        success: false,
        message: "Validation failed",
        errors: validation.error.issues,
      });
    }

    const chatId = req.params.chatId;
    if (!isValidUuid(chatId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid chat ID",
      });
    }

    const { senderId, text } = validation.data;
    const chat = await getParticipantChat(chatId);
    if (!chat) {
      return res.status(404).json({
        success: false,
        message: "Chat not found",
      });
    }

    const isParticipant = chat.chatParticipants.some(
      (participant) => participant.userId === senderId
    );
    if (!isParticipant) {
      return res.status(403).json({
        success: false,
        message: "You are not a participant of this chat",
      });
    }

    const messageRef = firestore
      .collection("chats")
      .doc(chatId)
      .collection("messages")
      .doc();

    await messageRef.set({
      senderId,
      text,
      createdAt: FieldValue.serverTimestamp(),
    });

    const savedMessage = await messageRef.get();
    const messageData = savedMessage.data();

    await prisma.chat.update({
      where: { id: chatId },
      data: { lastMessageAt: new Date() },
    });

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

export async function getMessages(req: Request, res: Response) {
  try {
    const chatId = req.params.chatId;
    if (!isValidUuid(chatId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid chat ID",
      });
    }

    const validation = getMessagesQuerySchema.safeParse(req.query);
    if (!validation.success) {
      return res.status(400).json({
        success: false,
        message: "Invalid query parameters",
        errors: validation.error.issues,
      });
    }

    const { userId, limit, cursor } = validation.data;
    const chat = await getParticipantChat(chatId);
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

    const messagesRef = firestore
      .collection("chats")
      .doc(chatId)
      .collection("messages");

    let messagesQuery = messagesRef
      .orderBy("createdAt", "asc")
      .limit(limit + 1);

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

    const snapshot = await messagesQuery.get();
    const hasMore = snapshot.docs.length > limit;
    const pageDocs = snapshot.docs.slice(0, limit);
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
        pagination: { limit, hasMore, nextCursor },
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

export async function markMessageRead(req: Request, res: Response) {
  try {
    const chatId = req.params.chatId;
    if (!isValidUuid(chatId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid chat ID",
      });
    }

    const messageId = req.params.messageId;
    if (typeof messageId !== "string" || messageId.trim().length === 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid message ID",
      });
    }

    const validation = markReadSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({
        success: false,
        message: "Validation failed",
        errors: validation.error.issues,
      });
    }

    const { userId } = validation.data;
    const chat = await getParticipantChat(chatId);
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

    const message = messageSnapshot.data();
    if (message?.senderId === userId) {
      return res.status(400).json({
        success: false,
        message: "You cannot mark your own message as read",
      });
    }

    await messageRef.collection("readReceipts").doc(userId).set(
      {
        userId,
        readAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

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

export async function updateLastSeen(req: Request, res: Response) {
  try {
    const chatId = req.params.chatId;
    if (!isValidUuid(chatId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid chat ID",
      });
    }

    const validation = updateLastSeenSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({
        success: false,
        message: "Validation failed",
        errors: validation.error.flatten().fieldErrors,
      });
    }

    const { userId, messageId } = validation.data;
    const chat = await prisma.chat.findUnique({
      where: { id: chatId },
      include: { chatParticipants: true },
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

    const messageRef = firestore
      .collection("chats")
      .doc(chatId)
      .collection("messages")
      .doc(messageId);
    const messageSnapshot = await messageRef.get();

    if (!messageSnapshot.exists) {
      return res.status(404).json({
        success: false,
        message: "Message not found in this chat",
      });
    }

    const lastSeenRef = firestore
      .collection("chats")
      .doc(chatId)
      .collection("lastSeen")
      .doc(userId);

    await lastSeenRef.set(
      {
        userId,
        messageId,
        seenAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    const lastSeenSnapshot = await lastSeenRef.get();
    const lastSeenData = lastSeenSnapshot.data();
    const seenAt = lastSeenData?.seenAt;

    return res.status(200).json({
      success: true,
      message: "Last seen updated successfully",
      data: {
        chatId,
        userId,
        messageId,
        seenAt:
          seenAt instanceof Timestamp
            ? seenAt.toDate().toISOString()
            : null,
      },
    });
  } catch (error) {
    console.error("Update last seen error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to update last seen",
    });
  }
}

export async function createGroup(req: Request, res: Response) {
  try {
    const validation = createGroupSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({
        success: false,
        message: "Validation failed",
        errors: validation.error.issues,
      });
    }

    const { creatorId, participantIds } = validation.data;
    const uniqueParticipantIds = [...new Set([creatorId, ...participantIds])];

    if (uniqueParticipantIds.length < 3) {
      return res.status(400).json({
        success: false,
        message: "A group chat requires at least three unique users",
      });
    }

    const users = await prisma.user.findMany({
      where: { id: { in: uniqueParticipantIds } },
      select: { id: true },
    });

    if (users.length !== uniqueParticipantIds.length) {
      return res.status(404).json({
        success: false,
        message: "One or more users do not exist",
      });
    }

    // The first relation is the creator; all remaining relations are members.
    const chat = await prisma.chat.create({
      data: {
        isGroup: true,
        chatParticipants: {
          create: uniqueParticipantIds.map((userId) => ({ userId })),
        },
      },
      include: {
        chatParticipants: {
          include: {
            user: {
              select: { id: true, name: true, email: true },
            },
          },
          orderBy: { joinedAt: "asc" },
        },
      },
    });

    return res.status(201).json({
      success: true,
      message: "Group chat created successfully",
      data: {
        chatId: chat.id,
        isGroup: true,
        participants: chat.chatParticipants,
      },
    });
  } catch (error) {
    console.error("Create group chat error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to create group chat",
    });
  }
}

export async function addGroupParticipants(req: Request, res: Response) {
  try {
    const chatId = req.params.chatId;
    if (!isValidUuid(chatId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid chat ID",
      });
    }

    const validation = manageParticipantsSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({
        success: false,
        message: "Validation failed",
        errors: validation.error.issues,
      });
    }

    const { requesterId, participantIds } = validation.data;
    const chat = await getParticipantChat(chatId);

    if (!chat) {
      return res.status(404).json({
        success: false,
        message: "Chat not found",
      });
    }
    if (!chat.isGroup) {
      return res.status(400).json({
        success: false,
        message: "Participants can only be added to a group chat",
      });
    }

    const requesterIsParticipant = chat.chatParticipants.some(
      (participant) => participant.userId === requesterId
    );
    if (!requesterIsParticipant) {
      return res.status(403).json({
        success: false,
        message: "You are not a participant of this group",
      });
    }

    const uniqueParticipantIds = [...new Set(participantIds)];
    const users = await prisma.user.findMany({
      where: { id: { in: uniqueParticipantIds } },
      select: { id: true },
    });

    if (users.length !== uniqueParticipantIds.length) {
      return res.status(404).json({
        success: false,
        message: "One or more users do not exist",
      });
    }

    await prisma.chatParticipant.createMany({
      data: uniqueParticipantIds.map((userId) => ({ chatId, userId })),
      skipDuplicates: true,
    });

    const updatedChat = await prisma.chat.findUnique({
      where: { id: chatId },
      include: {
        chatParticipants: {
          include: {
            user: {
              select: { id: true, name: true, email: true },
            },
          },
        },
      },
    });

    return res.status(200).json({
      success: true,
      message: "Participants added successfully",
      data: {
        chatId,
        participants: updatedChat?.chatParticipants ?? [],
      },
    });
  } catch (error) {
    console.error("Add group participants error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to add group participants",
    });
  }
}

export async function removeGroupParticipant(req: Request, res: Response) {
  try {
    const chatId = req.params.chatId;
    const participantId = req.params.participantId;

    if (!isValidUuid(chatId) || !isValidUuid(participantId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid chat or participant ID",
      });
    }

    const validation = removeParticipantSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({
        success: false,
        message: "Validation failed",
        errors: validation.error.issues,
      });
    }

    const { requesterId } = validation.data;
    const chat = await prisma.chat.findUnique({
      where: { id: chatId },
      include: { chatParticipants: true },
    });

    if (!chat) {
      return res.status(404).json({
        success: false,
        message: "Chat not found",
      });
    }
    if (!chat.isGroup) {
      return res.status(400).json({
        success: false,
        message: "Participants can only be removed from a group chat",
      });
    }

    const participantIds = chat.chatParticipants.map(
      (participant) => participant.userId
    );
    if (!participantIds.includes(requesterId)) {
      return res.status(403).json({
        success: false,
        message: "You are not a participant of this group",
      });
    }

    if (!participantIds.includes(participantId)) {
      return res.status(404).json({
        success: false,
        message: "Participant not found in this group",
      });
    }

    await prisma.chatParticipant.delete({
      where: {
        chatId_userId: { chatId, userId: participantId },
      },
    });

    return res.status(200).json({
      success: true,
      message: "Participant removed successfully",
      data: { chatId, participantId },
    });
  } catch (error) {
    console.error("Remove group participant error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to remove group participant",
    });
  }
}

export async function editMessage(req: Request, res: Response) {
  try {
    const chatId = req.params.chatId;
    const messageId = req.params.messageId;

    if (!isValidUuid(chatId) || typeof messageId !== "string" || messageId.trim().length === 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid chat or message ID",
      });
    }

    const validation = editMessageSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({
        success: false,
        message: "Validation failed",
        errors: validation.error.issues,
      });
    }

    const { senderId, text } = validation.data;
    const chat = await getParticipantChat(chatId);

    if (!chat) {
      return res.status(404).json({
        success: false,
        message: "Chat not found",
      });
    }

    const isParticipant = chat.chatParticipants.some(
      (participant) => participant.userId === senderId
    );
    if (!isParticipant) {
      return res.status(403).json({
        success: false,
        message: "You are not a participant of this chat",
      });
    }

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

    const message = messageSnapshot.data();
    if (message?.senderId !== senderId) {
      return res.status(403).json({
        success: false,
        message: "You can only edit your own messages",
      });
    }

    await messageRef.update({
      text,
      editedAt: FieldValue.serverTimestamp(),
    });

    return res.status(200).json({
      success: true,
      message: "Message updated successfully",
      data: { chatId, messageId, text, edited: true },
    });
  } catch (error) {
    console.error("Edit message error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to edit message",
    });
  }
}

export async function deleteMessage(req: Request, res: Response) {
  try {
    const chatId = req.params.chatId;
    const messageId = req.params.messageId;

    if (!isValidUuid(chatId) || typeof messageId !== "string" || messageId.trim().length === 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid chat or message ID",
      });
    }

    const validation = deleteMessageSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({
        success: false,
        message: "Validation failed",
        errors: validation.error.issues,
      });
    }

    const { senderId } = validation.data;
    const chat = await getParticipantChat(chatId);

    if (!chat) {
      return res.status(404).json({
        success: false,
        message: "Chat not found",
      });
    }

    const isParticipant = chat.chatParticipants.some(
      (participant) => participant.userId === senderId
    );
    if (!isParticipant) {
      return res.status(403).json({
        success: false,
        message: "You are not a participant of this chat",
      });
    }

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

    const message = messageSnapshot.data();
    if (message?.senderId !== senderId) {
      return res.status(403).json({
        success: false,
        message: "You can only delete your own messages",
      });
    }

    await messageRef.delete();

    return res.status(200).json({
      success: true,
      message: "Message deleted successfully",
      data: { chatId, messageId, deleted: true },
    });
  } catch (error) {
    console.error("Delete message error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to delete message",
    });
  }
}
