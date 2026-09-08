import {
  deleteRepositoryPartition,
  listRepositoryPartitions,
  loadRepositoryPartition,
  RepositoryMetadata,
  saveRepositoryMetadataOnly,
} from "./storage/partitioned-store.service.js";

import { initializeStore } from "./vector.service.js";

export type RepositoryCache = RepositoryMetadata;

/* Bump this whenever a change requires repositories to be re-indexed. */
export const REPOSITORY_INDEX_VERSION = 6;

export const initializeRepositoryCache = async (): Promise<void> => {
  await initializeStore();
};

export const getCachedRepository = async (
  repositoryId: string
): Promise<RepositoryCache | undefined> => {
  await initializeStore();
  const partition = await loadRepositoryPartition(repositoryId);
  return partition?.metadata;
};

export const saveRepositoryCache = async (
  repository: RepositoryCache
): Promise<void> => {
  await initializeStore();
  await saveRepositoryMetadataOnly(repository);
};

export const deleteRepositoryCache = async (
  repositoryId: string
): Promise<boolean> => {
  await initializeStore();
  return deleteRepositoryPartition(repositoryId);
};

export const getAllCachedRepositories = async (): Promise<RepositoryCache[]> => {
  await initializeStore();
  return listRepositoryPartitions();
};
