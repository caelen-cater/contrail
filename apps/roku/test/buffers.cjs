// For the simulator, in every thread: node --require ./test/buffers.cjs ...
// It reads a font through the memory behind the file, and Node lets files under 4 KB share that memory. The
// small fonts of the channel would then not be found.
Buffer.poolSize = 0
