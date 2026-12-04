// What the assistant (总管) may ask of this app. This list is copied into acde.config.jsonc by scripts/gen-actions.js,
// and src/actions.js answers each name. Descriptions say what the action does, what it takes and what it returns,
// because the assistant reads them to decide when to call an action.
//
// The assistant has no file paths. It names files by folder ("root": documents, pictures, videos or downloads) and a
// path inside it, and list_files shows what is there. Results go to the Downloads folder unless told otherwise.

const obj = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
// Outputs describe what comes back; they do not forbid extra fields.
const out = (properties = {}) => ({ type: 'object', properties })
const str = (description, extra = {}) => ({ type: 'string', description, ...extra })
// Smaller models often pass numbers as text ("80"), and the system refuses a call that does not fit the schema,
// so numbers also accept a numeric string; the page turns it into a number before using it (see coerce in actions.js).
const num = (description, min, max) => ({ type: ['number', 'string'], description, minimum: min, maximum: max })

const ROOTS = ['documents', 'pictures', 'videos', 'downloads']
const root = { type: 'string', enum: ROOTS, description: 'The folder the file is in: documents, pictures, videos or downloads.' }
const path = str('Path of the file inside that folder, for example "holiday/beach.png". Use list_files to see what exists.', { minLength: 1, maxLength: 400 })
const file = obj({ root, path }, ['root', 'path'])
const saveToDownloads = { type: 'boolean', description: 'Save the result into the Downloads folder when it is ready (default true).' }
const jobId = str('Id of the job, as returned by the conversion actions or list_jobs.')

const imageSettings = {
  format: { type: 'string', enum: ['same', 'jpeg', 'png', 'webp', 'avif', 'gif', 'tiff'], description: 'Output format; "same" (default) keeps the picture\'s own format.' },
  quality: num('Quality from 1 to 100 (default 80). Lower is smaller.', 1, 100),
  targetSizeKb: num('Compress to at most this many kilobytes instead of using quality (JPEG, WebP or AVIF reach it best).', 1, 100000),
  maxWidth: num('Shrink pictures wider than this many pixels (default: keep the size).', 1, 20000),
}
const videoSettings = {
  format: { type: 'string', enum: ['mp4', 'webm', 'mkv', 'mov', 'avi'], description: 'Output container (default mp4).' },
  quality: { type: 'string', enum: ['high', 'balanced', 'small'], description: 'High keeps more detail, small gives the smallest file (default balanced).' },
}
const jobOutput = out({
  jobId: { type: 'string' },
  status: { type: 'string' },
  name: { type: 'string', description: 'File name of the result.' },
  inputBytes: { type: 'number' },
  outputBytes: { type: 'number' },
  savedAs: { type: 'string', description: 'File name written into Downloads, when saved.' },
  details: { type: 'object' },
  error: { type: 'string' },
})

export const ACTIONS = [
  {
    name: 'get_status',
    description:
      'Reports the state of the app: the open tool, files waiting in the window, how many jobs are queued, running or finished, and whether the conversion service is connected. Takes no arguments.',
    inputSchema: obj(),
    outputSchema: out({
      tool: { type: 'string' },
      staged: { type: 'array', items: { type: 'object' } },
      jobs: { type: 'object' },
      connected: { type: 'boolean' },
    }),
    annotations: { readOnly: true },
  },
  {
    name: 'list_files',
    description:
      'Lists the files and folders inside one of the folders the app may read (documents, pictures, videos, downloads). Each entry has its name, whether it is a folder, its size and, for files, a kind: image, pdf, video or other. Use it to find the files to convert.',
    inputSchema: obj({ root, path: str('Folder inside the root; leave out for the top level.', { maxLength: 400 }) }, ['root']),
    outputSchema: out({ root: { type: 'string' }, path: { type: 'string' }, entries: { type: 'array', items: { type: 'object' } }, truncated: { type: 'boolean' } }),
    annotations: { readOnly: true },
  },
  {
    name: 'compress_image',
    description:
      'Compresses one picture and optionally converts its format (JPEG, PNG, WebP, AVIF, GIF, TIFF). Takes the picture\'s root and path plus optional format, quality, targetSizeKb or maxWidth. The job shows in the window with live progress; the action waits until it finishes and, unless saveToDownloads is false, saves the result into Downloads. Returns the sizes before and after.',
    inputSchema: obj({ ...file.properties, ...imageSettings, saveToDownloads }, ['root', 'path']),
    outputSchema: jobOutput,
    longRunning: true,
  },
  {
    name: 'merge_pdfs',
    description:
      'Merges two or more PDF files into one, in the order given. Takes files, a list of {root, path}. The job shows in the window; the action waits, then saves the merged PDF into Downloads unless saveToDownloads is false. Returns the page count.',
    inputSchema: obj({ files: { type: 'array', minItems: 2, maxItems: 50, items: file, description: 'The PDFs to merge, in order.' }, saveToDownloads }, ['files']),
    outputSchema: jobOutput,
    longRunning: true,
  },
  {
    name: 'convert_video',
    description:
      'Converts one video to another format (mp4, webm, mkv, mov, avi). Takes the video\'s root and path plus optional format and quality. Long videos take minutes: the window shows live progress and this action reports it while it waits. The result is saved into Downloads unless saveToDownloads is false.',
    inputSchema: obj({ ...file.properties, ...videoSettings, saveToDownloads }, ['root', 'path']),
    outputSchema: jobOutput,
    longRunning: true,
  },
  {
    name: 'convert_batch',
    description:
      'Runs the same conversion on many files at once as one batch: tool "compress-image" or "convert-video", the files as a list of {root, path}, and the settings for that tool (format, quality, targetSizeKb, maxWidth for images; format, quality for videos). The batch shows in the window with an overall progress bar and one bar per file. The action waits until every file has finished and returns one entry per file.',
    inputSchema: obj(
      {
        tool: { type: 'string', enum: ['compress-image', 'convert-video'], description: 'Which conversion to run.' },
        files: { type: 'array', minItems: 1, maxItems: 100, items: file, description: 'The files to convert.' },
        format: str('Output format. Images: same (default), jpeg, png, webp, avif, gif, tiff. Videos: mp4 (default), webm, mkv, mov, avi.'),
        quality: { type: ['number', 'string'], description: 'Images: a number from 1 to 100 (default 80). Videos: high, balanced (default) or small.' },
        targetSizeKb: imageSettings.targetSizeKb,
        maxWidth: imageSettings.maxWidth,
        saveToDownloads,
      },
      ['tool', 'files'],
    ),
    outputSchema: out({ batch: { type: 'string' }, jobs: { type: 'array', items: jobOutput } }),
    longRunning: true,
  },
  {
    name: 'list_jobs',
    description: 'Lists the jobs in the window, newest first: id, tool, file name, status (queued, running, done, failed, cancelled), progress in percent, seconds left for a running job (etaSeconds) and the result name. The optional status keeps only jobs in that state.',
    inputSchema: obj({ status: { type: 'string', enum: ['queued', 'running', 'done', 'failed', 'cancelled'], description: 'Only jobs in this state.' } }),
    outputSchema: out({ jobs: { type: 'array', items: { type: 'object' } } }),
    annotations: { readOnly: true },
  },
  {
    name: 'get_job',
    description: 'Returns one job in full: status, progress, error text, and for a finished job the result details (sizes, dimensions, pages).',
    inputSchema: obj({ jobId }, ['jobId']),
    outputSchema: jobOutput,
    annotations: { readOnly: true },
  },
  {
    name: 'save_result',
    description: 'Saves the result of a finished job into the Downloads folder (a name that is taken gets "(2)"). Returns the file name written.',
    inputSchema: obj({ jobId }, ['jobId']),
    outputSchema: out({ savedAs: { type: 'string' } }),
  },
  {
    name: 'retry_job',
    description:
      'Queues a failed or cancelled job again with the same file and settings, waits for it to finish and, unless saveToDownloads is false, saves the result into Downloads. Takes jobId; the old entry is replaced by the new job, whose id is in the result.',
    inputSchema: obj({ jobId, saveToDownloads }, ['jobId']),
    outputSchema: jobOutput,
    longRunning: true,
  },
  {
    name: 'cancel_job',
    description: 'Stops a job that is waiting or running. Takes jobId. A finished job is left alone.',
    inputSchema: obj({ jobId }, ['jobId']),
    outputSchema: out({ cancelled: { type: 'boolean' } }),
  },
  {
    name: 'remove_job',
    description: 'Removes a finished, failed or cancelled job from the list and deletes its result file inside the app (files already saved to Downloads stay). Takes jobId.',
    inputSchema: obj({ jobId }, ['jobId']),
    outputSchema: out({ removed: { type: 'boolean' } }),
    annotations: { destructive: true },
  },
  {
    name: 'clear_finished',
    description: 'Removes every finished, failed or cancelled job from the list and deletes their result files inside the app. Files saved to Downloads stay.',
    inputSchema: obj(),
    outputSchema: out({ removed: { type: 'number' } }),
    annotations: { destructive: true },
  },
]
