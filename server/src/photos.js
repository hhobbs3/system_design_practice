// Profile photos are objects on the origin. The web server publishes a job
// that names these paths. A worker writes the resized file and acks the job.
export const photoQueue = 'photo-jobs'

export const photoTypes = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

export function photoPaths(id, ext) {
  return {
    originalPath: `/images/photos/${id}/original.${ext}`,
    resizedPath: `/images/photos/${id}/resized.jpg`,
  }
}
