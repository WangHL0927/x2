alter table embedding_config add column min_similarity double precision
  check (min_similarity is null or (min_similarity >= 0 and min_similarity < 1));
