import { createLocalPlannerStorageGateway } from './localStorageGateway';
import { createLocalScheduleEventAuthority } from './localScheduleEventAuthority';
import { createPlannerRepository } from './plannerRepository';
import type { PlannerRepository } from './repositoryContracts';
import { createScheduleEventBackedPlannerRepository } from './scheduleEventAuthorityRepository';

// The local adapter replaces whole shared collections. Keep their read/modify/write
// and compensation in one queue, shared by every repository using this Storage.
// Shared only within this module instance for the exact same Storage object.
// This is not a cross-tab or crash-atomic transaction.
const storageOperations = new WeakMap<Storage, Promise<void>>();

function runWithStorageAccess<T>(storage: Storage, operation: () => Promise<T>): Promise<T> {
  const previous = storageOperations.get(storage) ?? Promise.resolve();
  const result = previous.then(operation);
  storageOperations.set(storage, result.then(() => undefined, () => undefined));
  return result;
}

export function createLocalPlannerRepository(
  storage: Storage = window.localStorage,
): PlannerRepository {
  const gateway = createLocalPlannerStorageGateway(storage);
  const repository = createScheduleEventBackedPlannerRepository(
    createPlannerRepository(gateway),
    createLocalScheduleEventAuthority(gateway, storage),
  );

  // Include reads: schedule getters can migrate legacy data on first access.
  // Raw repositories stay private so all application access has one boundary.
  const coordinated = { ...repository };
  for (const [name, operation] of Object.entries(repository)) {
    Object.defineProperty(coordinated, name, {
      value: (...args: unknown[]) => runWithStorageAccess(
        storage,
        async () => Reflect.apply(operation, repository, args),
      ),
    });
  }
  coordinated.applyTimetableNormalizationIfCurrent = (mutation, expected) =>
    runWithStorageAccess(storage, async () => {
      const owner = mutation.userId;
      const [scheduleTemplates, timetableTerms, timetablePeriods] = await Promise.all([
        repository.getScheduleTemplates(owner),
        repository.getTimetableTerms(owner),
        repository.getTimetablePeriods(owner),
      ]);
      if (JSON.stringify(scheduleTemplates) !== JSON.stringify(expected.scheduleTemplates)
        || JSON.stringify(timetableTerms) !== JSON.stringify(expected.timetableTerms)
        || JSON.stringify(timetablePeriods) !== JSON.stringify(expected.timetablePeriods)) {
        return { scheduleTemplates, timetableTerms, timetablePeriods };
      }
      // Use the inner repository; re-entering the facade would wait on this queue.
      await repository.applyTimetableMutation(mutation);
      return null;
    });
  return coordinated;
}
