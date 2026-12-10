// The existing feed guide is centered at (0, .674, -.182), tilted about X by -.32.
// Bring the front face of the stock onto that support above the roller throat.
const smooth = (v: number) => {
  const t = Math.min(1, Math.max(0, v));
  return t * t * (3 - 2 * t);
};

export function feedSupport(y: number, z: number, strength: number) {
  const face = -.182 + (y - .674) * Math.tan(-.32) + .028;
  const alongGuide = smooth((y - .48) / .22) * (1 - smooth((y - .81) / .22));
  const aboveBar = smooth((y - 1.025) / .08) * (1 - smooth(Math.abs(z + .27) / .17));
  return {
    y: y - .042 * aboveBar * strength,
    z: z - Math.max(0, z - face - .049) * alongGuide * strength,
  };
}
