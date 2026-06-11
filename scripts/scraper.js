import { runIngestionPipeline } from '../ingestion/pipeline.js';

export const runScrape = async (options = {}) => runIngestionPipeline(options);
