/**
 * Pure TypeScript ML preprocessing, K-Fold cross-validation, and regression models:
 *   - Ridge Regression (L2-regularized closed-form normal equations)
 *   - Random Forest Regressor (bagged CART decision trees)
 *   - Gradient Boosting Regressor (stage-wise additive CART trees)
 */

export interface Regressor {
  fit(X: number[][], y: number[]): void;
  predict(X: number[][]): number[];
}

export interface TabularSample {
  categorical: string[];
  numeric: number[];
}

/** Deterministic PRNG (Mulberry32) so K-Fold splits and ensembles are reproducible. */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One-Hot Encoder for categorical features + Z-score StandardScaler for numeric features. */
export class TabularPreprocessor {
  private categories: string[][] = [];
  private means: number[] = [];
  private stds: number[] = [];

  fitTransform(samples: TabularSample[]): number[][] {
    if (samples.length === 0) return [];
    const numCat = samples[0].categorical.length;
    const numNum = samples[0].numeric.length;

    this.categories = [];
    for (let c = 0; c < numCat; c++) {
      const uniq = Array.from(new Set(samples.map((s) => s.categorical[c]))).sort();
      this.categories.push(uniq);
    }

    this.means = new Array(numNum).fill(0);
    this.stds = new Array(numNum).fill(1);
    for (let j = 0; j < numNum; j++) {
      const mean =
        samples.reduce((acc, s) => acc + s.numeric[j], 0) / samples.length;
      const variance =
        samples.reduce((acc, s) => acc + (s.numeric[j] - mean) ** 2, 0) /
        samples.length;
      const std = Math.sqrt(variance);
      this.means[j] = mean;
      this.stds[j] = std > 1e-9 ? std : 1.0;
    }

    return this.transform(samples);
  }

  transform(samples: TabularSample[]): number[][] {
    return samples.map((s) => {
      const vec: number[] = [];
      for (let c = 0; c < this.categories.length; c++) {
        const cats = this.categories[c];
        const val = s.categorical[c];
        for (const cat of cats) {
          vec.push(val === cat ? 1 : 0);
        }
      }
      for (let j = 0; j < this.means.length; j++) {
        vec.push((s.numeric[j] - this.means[j]) / this.stds[j]);
      }
      return vec;
    });
  }
}

/** Solve linear system A * x = b via Gaussian elimination with partial pivoting. */
function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(M[r][col]);
      if (val > maxVal) {
        maxVal = val;
        pivotRow = r;
      }
    }
    if (pivotRow !== col) {
      [M[col], M[pivotRow]] = [M[pivotRow], M[col]];
    }
    const pivot = M[col][col];
    if (Math.abs(pivot) < 1e-12) continue;

    for (let r = col + 1; r < n; r++) {
      const factor = M[r][col] / pivot;
      for (let k = col; k <= n; k++) {
        M[r][k] -= factor * M[col][k];
      }
    }
  }

  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    const diag = M[i][i];
    if (Math.abs(diag) < 1e-12) {
      x[i] = 0;
      continue;
    }
    let sum = M[i][n];
    for (let k = i + 1; k < n; k++) {
      sum -= M[i][k] * x[k];
    }
    x[i] = sum / diag;
  }
  return x;
}

/** L2-regularized linear regression with unpenalized intercept. */
export class RidgeRegressor implements Regressor {
  private alpha: number;
  private weights: number[] = [];
  private intercept = 0;

  constructor(alpha = 1.0) {
    this.alpha = alpha;
  }

  fit(X: number[][], y: number[]): void {
    const n = X.length;
    if (n === 0) return;
    const d = X[0].length;
    const p = d + 1; // last column is bias 1

    const XtX: number[][] = Array.from({ length: p }, () => new Array(p).fill(0));
    const Xty: number[] = new Array(p).fill(0);

    for (let i = 0; i < n; i++) {
      const row = X[i];
      for (let a = 0; a < p; a++) {
        const va = a < d ? row[a] : 1;
        Xty[a] += va * y[i];
        for (let b = a; b < p; b++) {
          const vb = b < d ? row[b] : 1;
          XtX[a][b] += va * vb;
        }
      }
    }

    for (let a = 0; a < p; a++) {
      for (let b = 0; b < a; b++) {
        XtX[a][b] = XtX[b][a];
      }
      if (a < d) {
        XtX[a][a] += this.alpha;
      } else {
        XtX[a][a] += 1e-8;
      }
    }

    const sol = solveLinearSystem(XtX, Xty);
    this.weights = sol.slice(0, d);
    this.intercept = sol[d];
  }

  predict(X: number[][]): number[] {
    return X.map((row) => {
      let sum = this.intercept;
      for (let j = 0; j < this.weights.length; j++) {
        sum += (row[j] ?? 0) * this.weights[j];
      }
      return sum;
    });
  }
}

interface TreeNode {
  isLeaf: boolean;
  value: number;
  featureIdx?: number;
  threshold?: number;
  left?: TreeNode;
  right?: TreeNode;
}

class DecisionTreeRegressor {
  private maxDepth: number;
  private minSamplesSplit: number;
  private maxFeatures: number | null;
  private rng: () => number;
  private root: TreeNode | null = null;

  constructor(options: {
    maxDepth: number;
    minSamplesSplit?: number;
    maxFeatures?: number | null;
    rng: () => number;
  }) {
    this.maxDepth = options.maxDepth;
    this.minSamplesSplit = options.minSamplesSplit ?? 2;
    this.maxFeatures = options.maxFeatures ?? null;
    this.rng = options.rng;
  }

  fit(X: number[][], y: number[]): void {
    const indices = X.map((_, idx) => idx);
    this.root = this.buildNode(X, y, indices, 0);
  }

  private buildNode(
    X: number[][],
    y: number[],
    indices: number[],
    depth: number
  ): TreeNode {
    const mean =
      indices.reduce((acc, idx) => acc + y[idx], 0) / Math.max(indices.length, 1);

    if (depth >= this.maxDepth || indices.length < this.minSamplesSplit) {
      return { isLeaf: true, value: mean };
    }

    const totalVar = indices.reduce((acc, idx) => acc + (y[idx] - mean) ** 2, 0);
    if (totalVar < 1e-9) {
      return { isLeaf: true, value: mean };
    }

    const nFeatures = X[0].length;
    let candidateFeatures: number[] = Array.from({ length: nFeatures }, (_, i) => i);
    if (this.maxFeatures !== null && this.maxFeatures < nFeatures) {
      // Fisher-Yates partial shuffle
      for (let i = candidateFeatures.length - 1; i > 0; i--) {
        const j = Math.floor(this.rng() * (i + 1));
        [candidateFeatures[i], candidateFeatures[j]] = [
          candidateFeatures[j],
          candidateFeatures[i],
        ];
      }
      candidateFeatures = candidateFeatures.slice(0, this.maxFeatures);
    }

    let bestScore = Infinity;
    let bestFeature = -1;
    let bestThreshold = 0;
    let bestLeft: number[] = [];
    let bestRight: number[] = [];

    for (const f of candidateFeatures) {
      const sorted = [...indices].sort((a, b) => X[a][f] - X[b][f]);
      const n = sorted.length;

      let leftSum = 0;
      let leftSqSum = 0;
      let rightSum = sorted.reduce((acc, idx) => acc + y[idx], 0);
      let rightSqSum = sorted.reduce((acc, idx) => acc + y[idx] * y[idx], 0);

      for (let i = 0; i < n - 1; i++) {
        const idx = sorted[i];
        const val = y[idx];
        leftSum += val;
        leftSqSum += val * val;
        rightSum -= val;
        rightSqSum -= val * val;

        const currX = X[idx][f];
        const nextX = X[sorted[i + 1]][f];
        if (Math.abs(nextX - currX) < 1e-9) continue;

        const leftCount = i + 1;
        const rightCount = n - leftCount;
        const leftSse = Math.max(0, leftSqSum - (leftSum * leftSum) / leftCount);
        const rightSse = Math.max(
          0,
          rightSqSum - (rightSum * rightSum) / rightCount
        );
        const score = leftSse + rightSse;

        if (score < bestScore) {
          bestScore = score;
          bestFeature = f;
          bestThreshold = (currX + nextX) / 2;
          bestLeft = sorted.slice(0, leftCount);
          bestRight = sorted.slice(leftCount);
        }
      }
    }

    if (bestFeature === -1 || bestLeft.length === 0 || bestRight.length === 0) {
      return { isLeaf: true, value: mean };
    }

    return {
      isLeaf: false,
      value: mean,
      featureIdx: bestFeature,
      threshold: bestThreshold,
      left: this.buildNode(X, y, bestLeft, depth + 1),
      right: this.buildNode(X, y, bestRight, depth + 1),
    };
  }

  predictOne(row: number[]): number {
    let node = this.root;
    while (node && !node.isLeaf) {
      const val = row[node.featureIdx!] ?? 0;
      node = val <= node.threshold! ? node.left! : node.right!;
    }
    return node ? node.value : 0;
  }

  predict(X: number[][]): number[] {
    return X.map((row) => this.predictOne(row));
  }
}

/** Bagged ensemble of CART regression trees. */
export class RandomForestRegressor implements Regressor {
  private nEstimators: number;
  private maxDepth: number;
  private seed: number;
  private trees: DecisionTreeRegressor[] = [];

  constructor(nEstimators = 40, maxDepth = 6, seed = 42) {
    this.nEstimators = nEstimators;
    this.maxDepth = maxDepth;
    this.seed = seed;
  }

  fit(X: number[][], y: number[]): void {
    const n = X.length;
    if (n === 0) return;
    const rng = createSeededRng(this.seed);
    const maxFeatures = Math.max(1, Math.round(Math.sqrt(X[0].length)));
    this.trees = [];

    for (let t = 0; t < this.nEstimators; t++) {
      const bootX: number[][] = [];
      const bootY: number[] = [];
      for (let i = 0; i < n; i++) {
        const pick = Math.floor(rng() * n);
        bootX.push(X[pick]);
        bootY.push(y[pick]);
      }
      const tree = new DecisionTreeRegressor({
        maxDepth: this.maxDepth,
        maxFeatures,
        rng,
      });
      tree.fit(bootX, bootY);
      this.trees.push(tree);
    }
  }

  predict(X: number[][]): number[] {
    if (this.trees.length === 0) return X.map(() => 0);
    return X.map((row) => {
      let sum = 0;
      for (const tree of this.trees) {
        sum += tree.predictOne(row);
      }
      return sum / this.trees.length;
    });
  }
}

/** Stage-wise additive CART regression trees minimizing squared error. */
export class GradientBoostingRegressor implements Regressor {
  private nEstimators: number;
  private maxDepth: number;
  private learningRate: number;
  private seed: number;
  private baseValue = 0;
  private trees: DecisionTreeRegressor[] = [];

  constructor(nEstimators = 40, maxDepth = 3, learningRate = 0.08, seed = 42) {
    this.nEstimators = nEstimators;
    this.maxDepth = maxDepth;
    this.learningRate = learningRate;
    this.seed = seed;
  }

  fit(X: number[][], y: number[]): void {
    const n = X.length;
    if (n === 0) return;
    const rng = createSeededRng(this.seed);
    this.baseValue = y.reduce((acc, v) => acc + v, 0) / n;
    const preds = new Array<number>(n).fill(this.baseValue);
    this.trees = [];

    for (let t = 0; t < this.nEstimators; t++) {
      const residuals = y.map((val, i) => val - preds[i]);
      const tree = new DecisionTreeRegressor({
        maxDepth: this.maxDepth,
        maxFeatures: null,
        rng,
      });
      tree.fit(X, residuals);
      const step = tree.predict(X);
      for (let i = 0; i < n; i++) {
        preds[i] += this.learningRate * step[i];
      }
      this.trees.push(tree);
    }
  }

  predict(X: number[][]): number[] {
    return X.map((row) => {
      let val = this.baseValue;
      for (const tree of this.trees) {
        val += this.learningRate * tree.predictOne(row);
      }
      return val;
    });
  }
}

/** K-Fold cross-validated predictions matching Scikit-learn KFold(shuffle=True, random_state=42). */
export function crossValPredict(
  samples: TabularSample[],
  y: number[],
  nSplits: number,
  buildEstimator: () => Regressor,
  seed = 42
): number[] {
  const n = samples.length;
  const indices = Array.from({ length: n }, (_, i) => i);
  const rng = createSeededRng(seed);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }

  const folds: number[][] = Array.from({ length: nSplits }, () => []);
  for (let i = 0; i < n; i++) {
    folds[i % nSplits].push(indices[i]);
  }

  const outPreds = new Array<number>(n).fill(0);
  for (let f = 0; f < nSplits; f++) {
    const testSet = new Set(folds[f]);
    const trainSamples: TabularSample[] = [];
    const trainY: number[] = [];
    const testIndices: number[] = [];
    const testSamples: TabularSample[] = [];

    for (let i = 0; i < n; i++) {
      if (testSet.has(i)) {
        testIndices.push(i);
        testSamples.push(samples[i]);
      } else {
        trainSamples.push(samples[i]);
        trainY.push(y[i]);
      }
    }

    const preprocessor = new TabularPreprocessor();
    const XTrain = preprocessor.fitTransform(trainSamples);
    const XTest = preprocessor.transform(testSamples);
    const model = buildEstimator();
    model.fit(XTrain, trainY);
    const foldPreds = model.predict(XTest);
    for (let k = 0; k < testIndices.length; k++) {
      outPreds[testIndices[k]] = foldPreds[k];
    }
  }

  return outPreds;
}

export function meanAbsoluteError(yTrue: number[], yPred: number[]): number {
  if (yTrue.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < yTrue.length; i++) {
    sum += Math.abs(yTrue[i] - yPred[i]);
  }
  return sum / yTrue.length;
}

export function rootMeanSquaredError(yTrue: number[], yPred: number[]): number {
  if (yTrue.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < yTrue.length; i++) {
    const diff = yTrue[i] - yPred[i];
    sumSq += diff * diff;
  }
  return Math.sqrt(sumSq / yTrue.length);
}

/** Extract Monday=0..Sunday=6 day of week matching Python pandas day_of_week. */
export function getIsoDayOfWeek(isoDate: string): number {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return 0;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  // JS getUTCDay: Sunday=0, Monday=1..Saturday=6 -> Monday=0..Sunday=6
  return (dt.getUTCDay() + 6) % 7;
}
