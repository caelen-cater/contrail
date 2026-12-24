//! Where random bytes come from.

use core::fmt;

use sha2::{Digest, Sha256};
use zeroize::{Zeroize, Zeroizing};

/// A source of random bytes: the operating system's, or a seeded one for tests.
pub struct Rng(Source);

enum Source {
    System,
    Seeded { seed: [u8; 32], block: u64 },
}

impl Rng {
    /// The operating system's generator. Everything but a test uses this one.
    pub fn system() -> Self {
        Self(Source::System)
    }

    /// A predictable generator, so that a test can be repeated. Anyone who knows
    /// the seed knows every key made from it.
    pub fn seeded_for_tests(seed: u64) -> Self {
        let mut key = [0; 32];
        key[..8].copy_from_slice(&seed.to_le_bytes());
        Self(Source::Seeded {
            seed: key,
            block: 0,
        })
    }

    /// Fills `out`.
    ///
    /// # Panics
    ///
    /// When the operating system has no randomness to give. Nothing safe can be
    /// done without it.
    pub fn fill(&mut self, out: &mut [u8]) {
        match &mut self.0 {
            Source::System => {
                getrandom::fill(out).expect("the operating system gives random bytes");
            }
            Source::Seeded { seed, block } => {
                for chunk in out.chunks_mut(32) {
                    let mut hash = Sha256::new();
                    hash.update(*seed);
                    hash.update(block.to_le_bytes());
                    *block += 1;
                    chunk.copy_from_slice(&hash.finalize()[..chunk.len()]);
                }
            }
        }
    }

    /// `N` random bytes.
    pub fn bytes<const N: usize>(&mut self) -> [u8; N] {
        let mut out = [0; N];
        self.fill(&mut out);
        out
    }

    /// A number from 0 to `limit - 1`, each as likely as the others.
    pub fn below(&mut self, limit: u32) -> u32 {
        assert!(limit > 0, "a range needs at least one number");
        let unbiased = u32::MAX - u32::MAX % limit;
        loop {
            let value = u32::from_le_bytes(self.bytes());
            if value < unbiased {
                return value % limit;
            }
        }
    }

    /// One item of `items`, each as likely as the others.
    pub fn pick<T: Copy>(&mut self, items: &[T]) -> T {
        items[self.below(items.len() as u32) as usize]
    }

    /// An independent generator of the same kind.
    pub fn fork(&mut self) -> Self {
        self.fork_seed()
            .map_or_else(Self::system, |seed| Self::from_seed(*seed))
    }
}

impl Rng {
    /// What an independent generator of the same kind starts from, for code that
    /// cannot hold a generator itself. `None` stands for the operating system's.
    pub(crate) fn fork_seed(&mut self) -> Option<Zeroizing<[u8; 32]>> {
        match self.0 {
            Source::System => None,
            Source::Seeded { .. } => Some(Zeroizing::new(self.bytes())),
        }
    }

    pub(crate) fn from_seed(seed: [u8; 32]) -> Self {
        Self(Source::Seeded { seed, block: 0 })
    }
}

impl fmt::Debug for Rng {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self.0 {
            Source::System => "Rng(system)",
            Source::Seeded { .. } => "Rng(seeded for tests)",
        })
    }
}

impl Drop for Rng {
    fn drop(&mut self) {
        if let Source::Seeded { seed, .. } = &mut self.0 {
            seed.zeroize();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seeded_generators_repeat_and_differ_by_seed() {
        let (mut a, mut b, mut c) = (
            Rng::seeded_for_tests(1),
            Rng::seeded_for_tests(1),
            Rng::seeded_for_tests(2),
        );
        let first: [u8; 40] = a.bytes();
        assert_eq!(first, b.bytes());
        assert_ne!(first, c.bytes());
        assert_ne!(first, a.bytes());
        assert_ne!(a.fork().bytes::<32>(), b.fork().fork().bytes::<32>());
    }

    #[test]
    fn below_reaches_every_value_and_no_other() {
        let mut rng = Rng::system();
        let mut seen = [false; 27];
        for _ in 0..5000 {
            seen[rng.below(27) as usize] = true;
        }
        assert!(seen.iter().all(|s| *s));
    }
}
