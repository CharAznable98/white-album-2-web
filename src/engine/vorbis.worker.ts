// Instantiate the WASM decoder only for a browser missing native Vorbis.
// Each job owns its worker, so cancelling a long track releases its heap.
import { OggVorbisDecoder } from "@wasm-audio-decoders/ogg-vorbis";

self.onmessage=async ({data}:MessageEvent<ArrayBuffer>)=>{
  const decoder=new OggVorbisDecoder();
  try {
    await decoder.ready;
    const {channelData,sampleRate,samplesDecoded}=await decoder.decodeFile(new Uint8Array(data));
    if (!channelData.length || !samplesDecoded || !sampleRate) throw new Error("Empty audio");
    self.postMessage({channelData,sampleRate,samplesDecoded},
      {transfer:channelData.map(channel=>channel.buffer as ArrayBuffer)});
  } catch {
    self.postMessage({failed:true});
  } finally {
    decoder.free();
  }
};
