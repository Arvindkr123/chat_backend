import type { Request, Response } from "express";
import { Prisma } from "../generated/prisma/client";
import { Timestamp } from "firebase-admin/firestore";
import { z } from "zod";
import { firestore } from "../lib/firebase";
import { prisma } from "../lib/prisma";

const createUserSchema = z.object({
  name: z.string().min(2, "Name must contain at least 2 characters"),
  email: z.string().email("Please provide a valid email"),
});

export async function createUser(req: Request, res: Response) {
  try {
    const validation = createUserSchema.safeParse(req.body);

    if (!validation.success) {
      return res.status(400).json({
        success: false,
        message: "Validation failed",
        errors: validation.error.issues,
      });
    }

    const { name, email } = validation.data;
    const existingUser = await prisma.user.findUnique({
      where: { email },
    });

    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: "User with this email already exists",
      });
    }

    const user = await prisma.user.create({
      data: { name, email },
    });

    return res.status(201).json({
      success: true,
      message: "User created successfully",
      data: user,
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return res.status(409).json({
        success: false,
        message: "Email already exists",
      });
    }

    console.error("Create user error:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}

export async function getUserChats(req: Request, res: Response) {
  try {
    const userIdParam = req.params.userId;

    if (
      typeof userIdParam !== "string" ||
      !z.string().uuid().safeParse(userIdParam).success
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid user ID",
      });
    }

    const userId = userIdParam;
    const user = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    const chats = await prisma.chat.findMany({
      where: {
        chatParticipants: {
          some: { userId },
        },
      },
      include: {
        chatParticipants: {
          select: {
            userId: true,
            joinedAt: true,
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
      orderBy: [
        {
          lastMessageAt: {
            sort: "desc",
            nulls: "last",
          },
        },
        { createdAt: "desc" },
      ],
    });

    const chatsWithDetails = await Promise.all(
      chats.map(async (chat) => {
        const chatRef = firestore.collection("chats").doc(chat.id);

        const latestMessageSnapshot = await chatRef
          .collection("messages")
          .orderBy("createdAt", "desc")
          .limit(1)
          .get();

        let latestMessage = null;
        if (!latestMessageSnapshot.empty) {
          const messageDoc = latestMessageSnapshot.docs[0];
          const messageData = messageDoc?.data();
          const createdAt = messageData?.createdAt;

          latestMessage = {
            messageId: messageDoc?.id,
            senderId: messageData?.senderId,
            text: messageData?.text,
            createdAt:
              createdAt instanceof Timestamp
                ? createdAt.toDate().toISOString()
                : null,
          };
        }

        const lastSeenSnapshot = await chatRef
          .collection("lastSeen")
          .doc(userId)
          .get();

        let lastSeen = null;
        if (lastSeenSnapshot.exists) {
          const lastSeenData = lastSeenSnapshot.data();
          const seenAt = lastSeenData?.seenAt;

          lastSeen = {
            messageId: lastSeenData?.messageId ?? null,
            seenAt:
              seenAt instanceof Timestamp
                ? seenAt.toDate().toISOString()
                : null,
          };
        }

        return {
          chatId: chat.id,
          isGroup: chat.isGroup,
          createdAt: chat.createdAt,
          lastMessageAt: chat.lastMessageAt,
          participants: chat.chatParticipants,
          latestMessage,
          lastSeen,
        };
      })
    );

    return res.status(200).json({
      success: true,
      message: "User chats retrieved successfully",
      count: chatsWithDetails.length,
      data: chatsWithDetails,
    });
  } catch (error) {
    console.error("Get user chats error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to retrieve user chats",
    });
  }
}
