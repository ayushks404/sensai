// "use server";

// import { db } from "@/lib/prisma";
// import { auth } from "@clerk/nextjs/server";
// import { revalidatePath } from "next/cache";
// import { generateAIInsights } from "./dashboard";

// export async function updateUser(data) {
//   const { userId } = await auth();
//   if (!userId) throw new Error("Unauthorized");

//   const user = await db.user.findUnique({
//     where: { clerkUserId: userId },
//   });

//   if (!user) throw new Error("User not found");

//   try {
//     // Start a transaction to handle both operations
//     const result = await db.$transaction(
//       async (tx) => {
//         // First check if industry exists
//         let industryInsight = await tx.industryInsight.findUnique({
//           where: {
//             industry: data.industry,
//           },
//         });

//         // If industry doesn't exist, create it with default values
//         if (!industryInsight) {
//           const insights = await generateAIInsights(data.industry);

//           industryInsight = await db.industryInsight.create({
//             data: {
//               industry: data.industry,
//               ...insights,
//               nextUpdate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
//             },
//           });
//         }

//         // Now update the user
//         const updatedUser = await tx.user.update({
//           where: {
//             id: user.id,
//           },
//           data: {
//             industry: data.industry,
//             experience: data.experience,
//             bio: data.bio,
//             skills: data.skills,
//           },
//         });

//         return { updatedUser, industryInsight };
//       },
//       {
//         timeout: 10000, // default: 5000
//       }
//     );

//     revalidatePath("/");
//     // return result.user;
//     return { success: true, ...result };
//   } catch (error) {
//     console.error("Error updating user and industry:", error.message);
//     throw new Error("Failed to update profile");
//   }
// }

// export async function getUserOnboardingStatus() {
//   const { userId } = await auth();
//   if (!userId) throw new Error("Unauthorized");

//   const user = await db.user.findUnique({
//     where: { clerkUserId: userId },
//   });

//   if (!user) throw new Error("User not found");

//   try {
//     const user = await db.user.findUnique({
//       where: {
//         clerkUserId: userId,
//       },
//       select: {
//         industry: true,
//       },
//     });

//     return {
//       isOnboarded: !!user?.industry,
//     };
//   } catch (error) {
//     console.error("Error checking onboarding status:", error);
//     throw new Error("Failed to check onboarding status");
//   }
// }













"use server";

import { db } from "@/lib/prisma";
import { auth, clerkClient } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { generateAIInsights } from "./dashboard";

/**
 * updateUser - safe onboarding server action
 * - finds or creates a minimal user record (includes Clerk email if available)
 * - ensures IndustryInsight exists (calls AI outside transaction; uses fallback)
 * - updates the user with robust parsing for skills (accepts array/string/JSON string)
 */
export async function updateUser(data) {
  const { userId } = await auth();
  if (!userId) throw new Error("Unauthorized");

  // find existing DB user
  let user = await db.user.findUnique({
    where: { clerkUserId: userId },
  });

  // create minimal user if not present (include email to satisfy NOT NULL)
  if (!user) {
    let email = null;
    try {
      const cUser = await clerkClient.users.getUser(userId);
      email = cUser?.emailAddresses?.[0]?.emailAddress ?? null;
    } catch (err) {
      console.warn("Could not fetch Clerk user email:", err?.message ?? err);
    }

    user = await db.user.create({
      data: {
        clerkUserId: userId,
        ...(email ? { email } : {}),
      },
    });
  }

  // Start safe flow where AI call is outside transaction
  try {
    // 1) Quick read: check if industryInsight exists (outside tx)
    let industryInsight = await db.industryInsight.findUnique({
      where: { industry: data.industry },
    });

    // 2) If not exists, call AI OUTSIDE the transaction (slow network call)
    let insights = null;
    if (!industryInsight) {
      try {
        insights = await generateAIInsights(data.industry);
      } catch (aiErr) {
        console.warn(
          "generateAIInsights failed, using fallback:",
          aiErr?.message ?? aiErr
        );
        // fallback must match schema types
        insights = {
          salaryRanges: [],
          growthRate: 0.0,
          demandLevel: "Medium",
          topSkills: [],
          marketOutlook: "Neutral",
          keyTrends: [],
          recommendedSkills: [],
          lastUpdated: new Date(),
        };
      }
    }

    // 3) Perform DB writes in a short transaction (only DB operations)
    const result = await db.$transaction(
      async (tx) => {
        // create industryInsight inside tx if it still doesn't exist
        if (!industryInsight) {
          industryInsight = await tx.industryInsight.create({
            data: {
              industry: data.industry,
              ...insights,
              nextUpdate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
            },
          });
        }

        // Debug log (remove if noisy)
        console.log("updateUser payload (debug):", {
          industry: data?.industry,
          experience: data?.experience,
          skillsType: typeof data?.skills,
          skillsValue: data?.skills,
          bio: data?.bio,
        });

        // robust skills parsing - accepts array, string, or JSON string
        const skillsArray = (() => {
          if (!data?.skills) return [];
          if (Array.isArray(data.skills)) {
            return data.skills.map((s) => String(s).trim()).filter(Boolean);
          }
          if (typeof data.skills === "string") {
            return data.skills.split(",").map((s) => s.trim()).filter(Boolean);
          }
          try {
            const parsed = JSON.parse(data.skills);
            if (Array.isArray(parsed)) return parsed.map((s) => String(s).trim()).filter(Boolean);
          } catch (e) {
            // ignore parse errors
          }
          return [String(data.skills)].map((s) => s.trim()).filter(Boolean);
        })();

        const updatedUser = await tx.user.update({
          where: { id: user.id },
          data: {
            industry: data.industry,
            experience: data.experience ? Number(data.experience) : null,
            bio: data.bio ?? null,
            skills: skillsArray,
          },
        });

        return { updatedUser, industryInsight };
      },
      {
        timeout: 10000, // small increase; transaction is short now
      }
    );

    revalidatePath("/");
    return { success: true, ...result };
  } catch (error) {
    console.error("Error updating user and industry:", error);
    throw new Error("Failed to update profile");
  }
}

export async function getUserOnboardingStatus() {
  const { userId } = await auth();
  if (!userId) throw new Error("Unauthorized");

  try {
    const u = await db.user.findUnique({
      where: { clerkUserId: userId },
      select: { industry: true },
    });

    return { isOnboarded: !!u?.industry };
  } catch (error) {
    console.error("Error checking onboarding status:", error);
    throw new Error("Failed to check onboarding status");
  }
}
