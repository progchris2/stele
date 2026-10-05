export function validateProjectName(name: string): string | undefined {
  if (!name || name.trim().length === 0) {
    return "Le nom du projet ne peut pas être vide.";
  }

  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(name)) {
    return "Le nom doit être en minuscules, chiffres et tirets uniquement (ex: my-app).";
  }

  if (name.length > 64) {
    return "Le nom ne peut pas dépasser 64 caractères.";
  }

  return undefined;
}
