import { pb } from "@/lib/pocketbase";
import { IComment } from "@/types/comment";
import { useQuery, useInfiniteQuery, useMutation, useQueryClient } from "react-query";
import { toast } from "sonner";
import { useAuthStore } from "@/store/auth-store";
import { isLocalBackendEnabled } from "@/lib/api";

export const GET_COMMENTS_KEY = "GET_COMMENTS";
export const GET_RECENT_COMMENTS_KEY = "GET_RECENT_COMMENTS";

type GetCommentsParams = {
  animeId: string;
  episodeNumber?: number;
  page?: number;
  perPage?: number;
};

export const useGetComments = ({
  animeId,
  episodeNumber,
  page = 1,
  perPage = 30,
}: GetCommentsParams) => {
  return useQuery({
    queryKey: [GET_COMMENTS_KEY, { animeId, episodeNumber, page, perPage }],
    queryFn: async () => {
      const filters = [];
      const filterParams: Record<string, string | number> = {};
      if (animeId) {
        filters.push("animeId = {:animeId}");
        filterParams.animeId = animeId;
      }
      if (episodeNumber !== undefined && episodeNumber !== null) {
        filters.push("episodeNumber = {:episodeNumber}");
        filterParams.episodeNumber = episodeNumber;
      }

      const res = await pb
        .collection<IComment>("comments")
        .getList(page, perPage, {
          filter: filters.length > 0 ? pb.filter(filters.join(" && "), filterParams) : "",
          expand: "user",
          sort: "-created",
          requestKey: null,
        });

      return {
        comments: res.items,
        totalItems: res.totalItems,
        totalPages: res.totalPages,
      };
    },
    enabled: !isLocalBackendEnabled() && !!animeId,
    staleTime: 1000 * 60 * 2, // 2 minutes cache
    refetchOnWindowFocus: false,
  });
};

export const useGetInfiniteComments = ({
  animeId,
  episodeNumber,
  perPage = 10,
}: {
  animeId: string;
  episodeNumber?: number;
  perPage?: number;
}) => {
  return useInfiniteQuery({
    queryKey: [GET_COMMENTS_KEY, { animeId, episodeNumber, perPage }],
    queryFn: async ({ pageParam = 1 }) => {
      const filters = [];
      const filterParams: Record<string, string | number> = {};
      if (animeId) {
        filters.push("animeId = {:animeId}");
        filterParams.animeId = animeId;
      }
      if (episodeNumber !== undefined && episodeNumber !== null && episodeNumber > 0) {
        filters.push("episodeNumber = {:episodeNumber}");
        filterParams.episodeNumber = episodeNumber;
      }

      const filterString = filters.length > 0
        ? pb.filter(filters.join(" && "), filterParams)
        : "";

      try {
        const res = await pb
          .collection<IComment>("comments")
          .getList(pageParam, perPage, {
            filter: filterString,
            expand: "user",
            sort: "-created",
            requestKey: null,
          });

        return {
          comments: res.items,
          totalItems: res.totalItems,
          totalPages: res.totalPages,
          page: pageParam,
        };
      } catch (err) {
        console.warn("Retrying comments query without expand:", err);
        const res = await pb
          .collection<IComment>("comments")
          .getList(pageParam, perPage, {
            filter: filterString,
            sort: "-created",
            requestKey: null,
          });

        return {
          comments: res.items,
          totalItems: res.totalItems,
          totalPages: res.totalPages,
          page: pageParam,
        };
      }
    },
    getNextPageParam: (lastPage) => {
      if (lastPage.page < lastPage.totalPages) {
        return lastPage.page + 1;
      }
      return undefined;
    },
    enabled: !isLocalBackendEnabled() && !!animeId,
    staleTime: 1000 * 60 * 2,
    refetchOnWindowFocus: false,
  });
};

export const useGetRecentComments = (limit: number = 10) => {
  return useQuery({
    queryKey: [GET_RECENT_COMMENTS_KEY, limit],
    queryFn: async () => {
      const res = await pb
        .collection<IComment>("comments")
        .getList(1, limit, {
          expand: "user",
          sort: "-created",
          requestKey: null,
        });

      return res.items;
    },
    enabled: !isLocalBackendEnabled(),
    staleTime: 1000 * 60 * 2,
    refetchOnWindowFocus: false,
  });
};

export type AddCommentInput = {
  content: string;
  animeId: string;
  animeTitle: string;
  episodeNumber: number;
  spoil: boolean;
};

export const useAddComment = () => {
  const queryClient = useQueryClient();
  const { auth } = useAuthStore();

  return useMutation({
    mutationFn: async (input: AddCommentInput) => {
      if (isLocalBackendEnabled()) {
        throw new Error("Comments are unavailable in the standalone APK because they require a shared server.");
      }
      if (!auth) {
        throw new Error("You must be logged in to comment.");
      }

      const newRecord = await pb.collection("comments").create({
        content: input.content,
        user: auth.id,
        animeId: input.animeId,
        animeTitle: input.animeTitle,
        episodeNumber: input.episodeNumber,
        spoil: input.spoil,
      });

      return newRecord;
    },
    onSuccess: () => {
      toast.success("Comment posted successfully!", {
        style: { background: "green" },
      });
      queryClient.invalidateQueries(GET_COMMENTS_KEY);
      queryClient.invalidateQueries(GET_RECENT_COMMENTS_KEY);
    },
    onError: (error: any) => {
      toast.error(error?.message || "Failed to post comment", {
        style: { background: "red" },
      });
    },
  });
};
