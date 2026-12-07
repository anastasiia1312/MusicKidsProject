import { fetchPublicTeachersCatalog } from './userDirectoryService';

export interface PublicTeacherCard {
  uid: string;
  name: string;
  photoURL: string | null;
  instruments: string[];
  bio?: string;
  singleLessonPrice?: number;
}

export const INSTRUMENT_LABELS: Record<string, string> = {
  guitar: 'Guitarra',
  ukulele: 'Ukulele',
  solfege: 'Solfeo',
  vocal: 'Vocal',
};

export function getInstrumentLabel(key: string): string {
  if (INSTRUMENT_LABELS[key]) return INSTRUMENT_LABELS[key];
  if (!key) return '';
  return key.charAt(0).toUpperCase() + key.slice(1);
}

/**
 * Obtiene los profesores activos para el catálogo del alumno mediante la Cloud Function
 * autorizada `getPublicTeachers` (sin lecturas directas de documentos privados en `users`).
 */
export async function getActiveTeachers(): Promise<PublicTeacherCard[]> {
  try {
    const publicTeachers = await fetchPublicTeachersCatalog();

    return publicTeachers.map((teacher) => ({
      uid: teacher.uid,
      name: teacher.name?.trim() || 'Profesor de Música',
      photoURL: teacher.photoURL || null,
      instruments: Array.isArray(teacher.instruments) ? teacher.instruments : [],
      bio: teacher.bio?.trim() || undefined,
      singleLessonPrice:
        typeof teacher.singleLessonPrice === 'number' && !isNaN(teacher.singleLessonPrice)
          ? teacher.singleLessonPrice
          : undefined,
    }));
  } catch (error) {
    console.error('Error al consultar catálogo de profesores activos:', error);
    throw error;
  }
}
