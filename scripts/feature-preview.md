# 墨章功能示例

[TOC]

## 1. 数学与正文

中文行内公式 $x+y$ 与勾股关系 $a^2+b^2=c^2$。English: $\frac{1}{2}+\sqrt{2}$ and $\alpha_i^2$.

$$
a+b=c
$$

$$
\begin{aligned}
x_1 &= 1+y \\
x_2 &= 2+y \\
x_3 &= 3+y
\end{aligned}
$$

## 2. 图表与代码

![小图](Content-Fold.assets/small.png)

| 测量项 | 计算式 |
| :--- | ---: |
| 半径 | $r^2$ |
| 周长 | $2\pi r$ |

```python
from math import sqrt


def norm(x, y):
    return sqrt(x*x + y*y)


points = [(3, 4), (5, 12), (8, 15)]
for x, y in points:
    print(norm(x, y))

# Literal $x+y$ in code.
print("done")
```

```shell
echo '$x+y$'
```

### 2.1 均值 $\mu$

- 样本值 $x_i$
- 标准差 $\sigma$

> 期望值 $E(X)$ 与样本均值不同。

#### 2.1.1 阅读与编辑

1. 从大纲定位本节。
2. 使用正文目录返回数学示例。

##### 2.1.1.1 行文示例

　　这是有首行缩进的中文段落。此处引用说明。[^demo]

普通段落：美元符号 \$5，价格 $12.50。行内代码 `$x+y$` 保持原样。

###### 2.1.1.1.1 注释

下方是脚注。更多操作可从墨章菜单打开。

[^demo]: 本文档为独立演示副本。
