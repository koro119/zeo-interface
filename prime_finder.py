#!/usr/bin/env python3
"""
Efficient prime number finder using the Sieve of Eratosthenes.
Time complexity: O(n log log n) where n is the upper limit checked.
"""

def sieve_of_eratosthenes(limit):
    """Generate primes up to limit using Sieve of Eratosthenes."""
    if limit < 2:
        return []

    is_prime = [True] * (limit + 1)
    is_prime[0] = is_prime[1] = False

    for i in range(2, int(limit**0.5) + 1):
        if is_prime[i]:
            for j in range(i*i, limit + 1, i):
                is_prime[j] = False

    return [num for num in range(2, limit + 1) if is_prime[num]]

def find_n_primes(n):
    """Find the first n prime numbers."""
    if n <= 0:
        return []

    # Estimate upper bound using prime number theorem
    # For n > 5: nth prime ≈ n * (ln(n) + ln(ln(n)))
    if n < 6:
        limit = 15
    else:
        import math
        limit = int(n * (math.log(n) + math.log(math.log(n)))) + 100

    primes = []
    while len(primes) < n:
        primes = sieve_of_eratosthenes(limit)
        if len(primes) < n:
            limit *= 2  # Double the limit if we didn't find enough

    return primes[:n]

def main():
    try:
        n = int(input("How many prime numbers do you want to find? "))

        if n <= 0:
            print("Please enter a positive integer.")
            return

        import time
        start_time = time.time()

        primes = find_n_primes(n)

        elapsed_time = time.time() - start_time

        print(f"\nFirst {n} prime numbers:")
        print(primes)
        print(f"\nTime taken: {elapsed_time:.4f} seconds")

    except ValueError:
        print("Invalid input. Please enter a valid integer.")
    except KeyboardInterrupt:
        print("\n\nOperation cancelled.")

if __name__ == "__main__":
    main()
