s/facts\.sample(factsSmplr, \(_[0-9]*\)\.xy, uint(round(\1\.z)), level(0\.0))/facts.read(uint2(clamp(\1.xy, 0.0, 0.998) * 512.0), uint(round(\1.z)), 0)/
