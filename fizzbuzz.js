for (let n = 1; n <= 100; n++) {
  let line = "";
  if (n % 3 === 0) line += "Fizz";
  if (n % 5 === 0) line += "Buzz";
  console.log(line || n);
}
