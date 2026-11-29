{#
  Overrides dbt-sqlserver's drop. Before dropping a view, the adapter's own version looks up
  the views that use it in sys.sql_expression_dependencies and drops those too. Only db_owner
  may read that catalog view, so the warehouse builder (packages/db/sql/warehouse-builder.sql)
  fails there. The lookup isn't needed here: no view is schema-bound, and every build recreates
  every model, upstream first. Check this against the adapter when dbt-sqlserver is bumped.
#}
{% macro sqlserver__get_drop_sql(relation) -%}
  {%- if relation.type not in ['view', 'table'] -%}
    {{ exceptions.raise_not_implemented('Invalid relation being dropped: ' ~ relation) }}
  {%- endif -%}
  {{ get_use_database_sql(relation.database) }}
  EXEC('DROP {{ relation.type }} IF EXISTS {{ relation.include(database=False) }};');
{% endmacro %}
